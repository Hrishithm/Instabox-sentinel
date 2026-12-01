const API = 'https://api.instabox.sh';
const LEASE_ID = 'keepalive-bot';
const LEASE_TTL_SECONDS = 1800;

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(run(env));
  },
};

async function api(env, method, path, body, needsIdem) {
  const headers = {
    'X-API-Key': env.INSTABOX_API_KEY,
  };
  if (body) {
    headers['Content-Type'] = 'application/json';
  }
  if (needsIdem) {
    headers['Idempotency-Key'] = crypto.randomUUID();
  }

  const res = await fetch(API + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });

  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    // No JSON body returned (for example, 204 No Content)
  }
  return { status: res.status, data };
}

async function notify(env, title, msg, priority, tags, dry) {
  const p = String(priority || 3);
  if (dry) {
    console.log(JSON.stringify({ dryRunAlert: true, title, priority: p, tags: tags || '', msg }));
    return;
  }
  if (!env.NTFY_TOPIC || env.NTFY_TOPIC === 'replace-with-your-ntfy-topic') {
    console.log(JSON.stringify({ skippedAlert: 'NTFY_TOPIC not set', title, priority: p, msg }));
    return;
  }
  await fetch('https://ntfy.sh/' + env.NTFY_TOPIC, {
    method: 'POST',
    body: msg,
    headers: {
      Title: title,
      Priority: p,
      Tags: tags || '',
    },
  });
}

function opIdOf(data) {
  return data && (data.id || data.operationId || (data.operation && data.operation.id));
}

async function waitOp(env, opId) {
  for (let i = 0; i < 4; i++) {
    const r = await api(env, 'GET', '/v1/operations/' + opId + '?wait=25s', null, false);
    if (r.status === 409 || r.status === 429) {
      return 'busy_' + r.status;
    }
    const s = r.data && r.data.state;
    if (s === 'succeeded' || s === 'failed') {
      return s;
    }
  }
  return 'timeout';
}

async function renewLease(env, id, dry) {
  if (dry) {
    console.log(JSON.stringify({ dryRunAction: 'PUT_LEASE', machineId: id, leaseId: LEASE_ID, ttlSeconds: LEASE_TTL_SECONDS }));
    return { status: 200, data: { dryRun: true } };
  }
  return api(env, 'PUT', '/v1/machines/' + id + '/activity-leases/' + LEASE_ID, { ttlSeconds: LEASE_TTL_SECONDS }, false);
}

async function run(env) {
  const id = env.MACHINE_ID;
  const margin = Number(env.MARGIN_MIN || 20);
  const dry = env.DRY_RUN === 'true';

  if (!id || id === 'replace-with-your-machine-id') {
    console.log(JSON.stringify({ error: 'MACHINE_ID is not configured' }));
    return;
  }
  if (!env.INSTABOX_API_KEY) {
    console.log(JSON.stringify({ error: 'INSTABOX_API_KEY secret is not configured' }));
    return;
  }

  const m = await api(env, 'GET', '/v1/machines/' + id, null, false);
  if (m.status !== 200 || !m.data) {
    await notify(env, 'Instabox bot error', 'GET machine failed: ' + m.status, 5, 'rotating_light', dry);
    return;
  }

  const machine = m.data;
  const state = machine.state;
  const runStartedAt = machine.runStartedAt || null;
  const maxRunMinutes = Number(machine.maxRunMinutes || 120);
  const cooldownUntil = machine.cooldownUntil || null;

  console.log(JSON.stringify({
    tick: new Date().toISOString(),
    dry,
    machineId: id,
    state,
    runStartedAt,
    maxRunMinutes,
    cooldownUntil,
  }));

  // 1. In-progress transitions: wait for the current operation to finish
  if (['suspending', 'resuming', 'starting', 'stopping', 'creating'].includes(state)) {
    console.log(JSON.stringify({ action: 'skip_in_progress', state }));
    return;
  }

  // 2. Active cooldown: wakes are refused until cooldownUntil passes
  if (cooldownUntil && Date.parse(cooldownUntil) > Date.now()) {
    await notify(env, 'Instabox cooldown', 'cooldown until ' + cooldownUntil, 5, 'warning', dry);
    return;
  }

  // 3. Running: renew activity lease and cycle before maxRunMinutes expires
  if (state === 'running') {
    const leaseRes = await renewLease(env, id, dry);
    if (leaseRes.status === 409 || leaseRes.status === 429) {
      console.log(JSON.stringify({ action: 'skip_lease_busy', status: leaseRes.status }));
      return;
    }
    if (leaseRes.status !== 200) {
      await notify(env, 'Instabox lease error', 'PUT lease failed: ' + leaseRes.status, 5, 'rotating_light', dry);
      return;
    }

    if (!runStartedAt) {
      console.log(JSON.stringify({ action: 'no_runStartedAt_skip_cycle' }));
      return;
    }

    const runStartedMs = Date.parse(runStartedAt);
    const expiresMs = runStartedMs + maxRunMinutes * 60000;
    const minutesLeft = (expiresMs - Date.now()) / 60000;

    console.log(JSON.stringify({
      action: 'checked_timer',
      minutesLeft: Number(minutesLeft.toFixed(2)),
      margin,
    }));

    if (minutesLeft <= margin) {
      if (dry) {
        console.log(JSON.stringify({
          dryRunAction: 'CYCLE_MACHINE',
          reason: 'minutesLeft <= margin',
          minutesLeft: Number(minutesLeft.toFixed(2)),
          margin,
        }));
        return;
      }

      const t0 = Date.now();

      const sus = await api(env, 'POST', '/v1/machines/' + id + '/suspend', null, true);
      if (sus.status === 409 || sus.status === 429) {
        console.log(JSON.stringify({ action: 'skip_suspend_busy', status: sus.status }));
        return;
      }
      const susOpId = opIdOf(sus.data);
      if (sus.status !== 202 || !susOpId) {
        await notify(env, 'Instabox suspend failed', 'POST suspend returned ' + sus.status, 5, 'rotating_light', false);
        return;
      }

      const susState = await waitOp(env, susOpId);
      if (susState !== 'succeeded') {
        await notify(env, 'Instabox suspend failed', 'Suspend operation ' + susOpId + ' ended as ' + susState, 5, 'rotating_light', false);
        return;
      }

      const res = await api(env, 'POST', '/v1/machines/' + id + '/resume', null, true);
      if (res.status === 409 || res.status === 429) {
        console.log(JSON.stringify({ action: 'skip_resume_busy', status: res.status }));
        return;
      }
      const resOpId = opIdOf(res.data);
      if (res.status !== 202 || !resOpId) {
        await notify(env, 'Instabox resume failed', 'POST resume returned ' + res.status, 5, 'rotating_light', false);
        return;
      }

      const resState = await waitOp(env, resOpId);
      if (resState !== 'succeeded') {
        await notify(env, 'Instabox resume failed', 'Resume operation ' + resOpId + ' ended as ' + resState, 5, 'rotating_light', false);
        return;
      }

      const downtimeSec = Math.round((Date.now() - t0) / 1000);
      const after = await api(env, 'GET', '/v1/machines/' + id, null, false);
      const afterMachine = after.data || {};
      const preserved = afterMachine.runtime ? afterMachine.runtime.processesPreserved : true;

      await renewLease(env, id, false);

      let cycleMsg = 'cycled the machine, new run started, downtime about ' + downtimeSec + ' seconds';
      if (preserved === false) {
        cycleMsg += ', app restarted fresh';
      }
      await notify(env, 'Instabox machine cycled', cycleMsg, 3, 'arrows_counterclockwise', false);
    }
    return;
  }

  // 4. Suspended: resume immediately
  if (state === 'suspended') {
    if (dry) {
      console.log(JSON.stringify({ dryRunAction: 'POST_RESUME', machineId: id }));
      return;
    }

    const res = await api(env, 'POST', '/v1/machines/' + id + '/resume', null, true);
    if (res.status === 409) {
      const code = res.data && (res.data.code || res.data.reason);
      if (code === 'machine_cooldown') {
        const retrySec = res.data.retryAfterSeconds ? (' (retry after ' + res.data.retryAfterSeconds + 's)') : '';
        await notify(env, 'Instabox cooldown', 'Resume blocked by machine_cooldown' + retrySec, 5, 'warning', false);
      } else {
        console.log(JSON.stringify({ action: 'skip_resume_conflict', code }));
      }
      return;
    }
    if (res.status === 429) {
      console.log(JSON.stringify({ action: 'skip_resume_rate_limit' }));
      return;
    }

    const resOpId = opIdOf(res.data);
    if (res.status !== 202 || !resOpId) {
      await notify(env, 'Instabox resume failed', 'POST resume returned ' + res.status, 5, 'rotating_light', false);
      return;
    }

    const resState = await waitOp(env, resOpId);
    if (resState !== 'succeeded') {
      await notify(env, 'Instabox resume failed', 'Resume operation ' + resOpId + ' ended as ' + resState, 5, 'rotating_light', false);
      return;
    }

    const after = await api(env, 'GET', '/v1/machines/' + id, null, false);
    const afterMachine = after.data || {};
    const preserved = afterMachine.runtime ? afterMachine.runtime.processesPreserved : true;

    await renewLease(env, id, false);

    let wakeMsg = 'woke the machine';
    if (preserved === false) {
      wakeMsg += ', app restarted fresh';
    }
    await notify(env, 'Instabox machine woke', wakeMsg, 4, 'zap', false);
    return;
  }

  // 5. Stopped: start machine (boots fresh)
  if (state === 'stopped') {
    if (dry) {
      console.log(JSON.stringify({ dryRunAction: 'POST_START', machineId: id }));
      return;
    }

    const st = await api(env, 'POST', '/v1/machines/' + id + '/start', null, true);
    if (st.status === 409 || st.status === 429) {
      console.log(JSON.stringify({ action: 'skip_start_busy', status: st.status }));
      return;
    }

    const stOpId = opIdOf(st.data);
    if (st.status !== 202 || !stOpId) {
      await notify(env, 'Instabox start failed', 'POST start returned ' + st.status, 5, 'rotating_light', false);
      return;
    }

    const stState = await waitOp(env, stOpId);
    if (stState !== 'succeeded') {
      await notify(env, 'Instabox start failed', 'Start operation ' + stOpId + ' ended as ' + stState, 5, 'rotating_light', false);
      return;
    }

    await renewLease(env, id, false);
    await notify(env, 'Instabox machine started', 'machine was stopped, app rebooted fresh', 4, 'warning', false);
    return;
  }

  // 6. Error or deleted
  if (state === 'error' || state === 'deleted') {
    await notify(env, 'Instabox machine ' + state, 'Machine is in ' + state + ' state. Manual check required.', 5, 'rotating_light', dry);
  }
}