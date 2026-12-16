<script lang="ts">
  import { onMount } from 'svelte';
  import { toDataURL } from 'qrcode';
  import { relayRequest, watchRelay } from './api';
  import { tr } from './i18n';
  let status = $state<any>(null), error = $state(''), busy = $state(false), qr = $state('');
  let dialog = $state<HTMLDialogElement>(), openedAt = $state('');
  let knownDeviceIds = $state<string[]>([]);
  let pairButton = $state<HTMLButtonElement>();
  let stopUpdates: () => void = () => {};
  let controllerId = $state('');
  let masterHost = $state<any>(null);
  async function toggleMaster(harness: string) { busy = true; error = ''; try { await relayRequest('/master', true, { harness, enabled: !status.master?.targets?.[harness]?.enabled }); masterHost = await relayRequest('/master'); await refresh(); } catch(e) { error = String(e); } finally { busy = false; } }
  async function checkMaster() { busy = true; error = ''; try { masterHost = await relayRequest('/master'); } catch(e) { error = String(e); } finally { busy = false; } }
  function observe() { stopUpdates(); stopUpdates = watchRelay(next => { status = { ...status, ...next }; }, message => { error = message; }); }
  const paired = $derived(openedAt && status?.devices?.find((d: any) => !knownDeviceIds.includes(d.id) && d.online && d.pairedAt >= openedAt && d.lastSeen >= openedAt));
  async function refresh() { status = await relayRequest('/status'); }
  async function saveController() {
    busy = true; error = '';
    try { await relayRequest('/controller', true, { threadId: controllerId.trim() }); await refresh(); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    finally { busy = false; }
  }
  async function act(path: string) {
    busy = true; error = '';
    try { if (path) await relayRequest(path, true); await refresh(); observe(); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    finally { busy = false; }
  }
  async function pair() {
    busy = true; error = '';
    try {
      if (!status.network?.serving) await relayRequest('/network/enable', true);
      await refresh(); observe(); const net = status.network;
      if (!net.serving || !net.connected) throw Error($tr('agents.networkRequired'));
      qr = await toDataURL(JSON.stringify({ version: 1, id: status.companion.id, name: status.companion.name,
        address: net.address, ip: net.ip }), { width: 440, margin: 3, color: { dark: '#17201b', light: '#faf9f5' } });
      knownDeviceIds = (status.devices || []).map((d: any) => d.id);
      openedAt = new Date().toISOString(); dialog?.showModal(); dialog?.querySelector('button')?.focus();
    } catch (e) { error = e instanceof Error ? e.message : String(e); }
    finally { busy = false; }
  }
  function focusDialog(event: KeyboardEvent) {
    if (event.key !== 'Tab' || !dialog) return;
    const buttons = [...dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const first = buttons[0], last = buttons.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
  onMount(() => {
    let disposed = false;
    void refresh().then(() => { if (!disposed) observe(); }).catch(e => { error = e.message; });
    return () => { disposed = true; stopUpdates(); };
  });
</script>

<div class="page-body relay-page">
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if status}
    <div class="mac-line"><span>{status.companion.name}</span><span class="connection-status"><i class:online={status.network?.serving}></i>{$tr(status.network?.serving ? 'agents.ready' : 'agents.privateOffline')}</span></div>
    <section aria-labelledby="agents-list-title">
      <header class="section-heading"><h2 id="agents-list-title">{$tr('agents.list')}</h2><span>{$tr('agents.autoDetected')}</span></header>
      <div class="agent-list">
        <div class="column-head" aria-hidden="true"><span>{$tr('agents.agent')}</span><span>{$tr('agents.support')}</span><span>{$tr('agents.relayed')}</span><span></span></div>
        {#each status.harnesses as agent (agent.id)}
          <article class="agent" aria-label={agent.name}>
            <div class="agent-row">
              <div class="agent-identity"><span class={'agent-icon ' + agent.id} aria-hidden="true">{agent.id === 'claude' ? '✳' : agent.id === 'codex' ? '⌘' : agent.name[0]}</span><div><h3>{agent.name}</h3><p class="connection-status"><i class:online={agent.detected && agent.enabled}></i>{$tr(!agent.detected ? 'agents.notInstalled' : agent.enabled ? 'agents.connected' : 'agents.disconnected')}</p></div></div>
              <span class="capability" class:native={agent.answerDelivery === 'native'}>{$tr(agent.answerDelivery === 'native' ? 'agents.questionsActivity' : agent.answerDelivery === 'controller' ? 'agents.controllerAnswers' : agent.answerDelivery === 'computer-use' ? 'agents.computerAnswers' : 'agents.activityOnly')}</span>
              <span class="counter" aria-label={$tr('agents.messagesRelayed')}>{(agent.messagesRelayed || 0).toLocaleString()}</span>
              <button class="btn" class:primary={!agent.enabled} disabled={busy || !agent.detected} onclick={() => act(`/integrations/${agent.id}/${agent.enabled ? 'disable' : 'enable'}`)}>{$tr(agent.enabled ? 'agents.disconnect' : 'agents.connectAgent')}</button>
            </div>
            <details><summary>{$tr('agents.integrationDetails')}</summary><div class="details-body"><p>{agent.nativeAnswerReason}</p>{#if agent.installation}<code>{agent.installation.version} · {agent.installation.path}</code>{/if}{#if agent.note}<p>{agent.note}</p>{/if}{#if ['antigravity','codex'].includes(agent.id)}<p>{$tr('agents.masterHint')}</p><button class="btn" disabled={busy} onclick={() => toggleMaster(agent.id)}>{$tr(status.master?.targets?.[agent.id]?.enabled ? 'agents.disableMaster' : 'agents.enableMaster')}</button><button class="btn" disabled={busy} onclick={checkMaster}>{$tr('agents.checkMaster')}</button>{#if masterHost}<p>{masterHost.host?.error || (masterHost.host?.ready ? $tr('agents.masterReady') : $tr('agents.masterSetup'))}</p>{/if}{/if}{#if agent.id === 'codex'}<label>{$tr('agents.controllerSession')}<input bind:value={controllerId} placeholder={status.controller?.threadId || ''} autocomplete="off" /></label><p>{$tr('agents.controllerHint')}</p><button class="btn" disabled={busy || !controllerId.trim()} onclick={saveController}>{$tr('agents.saveController')}</button>{/if}<button class="btn" disabled={busy} onclick={() => act(`/integrations/${agent.id}/uninstall`)}>{$tr('agents.uninstall')}</button></div></details>
          </article>
        {/each}
      </div>
    </section>
    <section aria-labelledby="devices-title">
      <header class="section-heading"><h2 id="devices-title">{$tr('agents.devices')} <small>{status.devices?.length || 0}</small></h2><button bind:this={pairButton} class="btn primary" disabled={busy} onclick={pair}>{$tr('agents.addDevice')}</button></header>
      <div class="device-list">
        {#each status.devices || [] as device (device.id)}
          <div class="device"><svg width="24" height="28" viewBox="0 0 24 28" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="4" y="2" width="16" height="24" rx="3"/><path d="M10 23h4"/></svg><div><h3>{device.name}</h3><p>{new Date(device.lastSeen).toLocaleString()}</p></div><span class="connection-status"><i class:online={device.online}></i>{$tr(device.online ? 'agents.online' : 'agents.offline')}</span></div>
        {:else}<div class="empty-devices"><h3>{$tr('agents.noDevices')}</h3><p>{$tr('agents.addFirstDevice')}</p></div>{/each}
      </div>
      <p class="private-note">{$tr('agents.privateConnection')}</p>
    </section>
    <details class="connection-details"><summary>{$tr('agents.connectionSettings')}</summary><div class="details-body"><p>{status.network?.error || status.network?.address}</p><div class="actions"><button class="btn" disabled={busy} onclick={() => act('')}>{$tr('agents.refresh')}</button><button class="btn" disabled={busy || !status.network?.connected} onclick={() => act(status.network?.serving ? '/network/disable' : '/network/enable')}>{$tr(status.network?.serving ? 'agents.stopSharing' : 'agents.startSharing')}</button></div></div></details>
  {:else}<p class="hint">{$tr('common.loading')}</p>{/if}
</div>
<dialog bind:this={dialog} class="pair-dialog" aria-labelledby="pair-title" onkeydown={focusDialog} onclose={() => pairButton?.focus()}>
  <div class="pair-header"><div><h2 id="pair-title">{$tr(paired ? 'agents.deviceConnected' : 'agents.addDevice')}</h2><p>{$tr(paired ? 'agents.pairedHint' : 'agents.scanHint')}</p></div><button class="btn" onclick={() => dialog?.close()}>{$tr('agents.close')}</button></div>
  {#if paired}<div class="pair-success"><span aria-hidden="true">✓</span><h3>{paired.name}</h3><p>{$tr('agents.online')}</p></div>
  {:else}<p class="pair-mac">{status?.companion?.name}</p>{#if qr}<img class="pair-qr" src={qr} alt={$tr('agents.qrAlt')} width="240" height="240"/>{/if}<p class="pair-status">{$tr('agents.waitingDevice')}</p><p class="pair-hint">{$tr('agents.loginHint')}</p>{/if}
</dialog>
<style>
  .relay-page{max-width:1040px;display:grid;gap:26px}.mac-line,.section-heading,.actions{display:flex;justify-content:space-between;align-items:center;gap:12px}.mac-line{color:var(--muted);font-size:12px}.section-heading{margin-bottom:13px}.section-heading h2{font-size:14px;margin:0}.section-heading>span,small{color:var(--muted);font-size:11px;font-weight:400}small{margin-left:6px}.agent-list,.device-list{border:1px solid var(--line);border-radius:11px;overflow:hidden;background:#191714}.column-head,.agent-row{display:grid;grid-template-columns:minmax(160px,1fr) 150px 70px 100px;align-items:center;gap:16px;padding:12px 18px}.column-head{font-size:10px;color:var(--muted);background:var(--card)}.column-head span:nth-child(3){text-align:right}.agent+.agent{border-top:1px solid var(--line)}.agent-row{min-height:72px}.agent-identity{display:flex;gap:11px;align-items:center;min-width:0}.agent-icon{display:grid;place-items:center;width:35px;height:35px;flex:none;border-radius:9px;background:#2c2a25;color:#eee5d8;font-size:22px}.deepseek{background:#1e2a3f;color:#80aafa}.claude{background:#382922;color:#cf967c}.antigravity{background:#242c2b;color:#9dbeb5}.qoder{background:#242c23;color:#afc990}h3{font-size:13px;font-weight:550;margin:0}.connection-status{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:11px;white-space:nowrap}.agent-identity p{margin:4px 0 0;font-size:10px}.connection-status i{width:6px;height:6px;background:#8a8074;border-radius:50%;flex:none}.connection-status i.online{background:#8ec8a3}.capability{font-size:11px;color:var(--muted)}.capability.native{color:#acd1b9}.counter{text-align:right;font-variant-numeric:tabular-nums}.agent-row>.btn{font-size:11px;padding:6px 8px}.agent>details{padding:0 18px 10px 64px;color:var(--muted);font-size:10px}.agent summary,.connection-details summary{cursor:pointer}.details-body{display:grid;gap:10px;padding:12px 0;font-size:12px}.details-body p{margin:0;line-height:1.6}.details-body code{font-size:11px;overflow-wrap:anywhere}.details-body>.btn{justify-self:start}.device{display:flex;align-items:center;gap:12px;padding:16px 18px}.device+.device{border-top:1px solid var(--line)}.device>svg{color:var(--muted)}.device p{font-size:11px;color:var(--muted);margin:3px 0 0}.device>.connection-status{margin-left:auto}.private-note{color:var(--muted);font-size:11px;margin:12px 0 0}.empty-devices{text-align:center;padding:30px 16px}.empty-devices p{font-size:12px;color:var(--muted);margin-bottom:0}.connection-details{font-size:11px;color:var(--muted);border-top:1px solid var(--line);padding-top:15px}.actions{justify-content:flex-start;flex-wrap:wrap}.error{color:var(--danger)}.pair-dialog{background:var(--card);color:var(--ink);border:1px solid #4c4337;border-radius:15px;padding:24px;width:min(420px,calc(100% - 32px));max-height:calc(100dvh - 32px);overflow:auto;box-shadow:0 24px 100px #0008}.pair-dialog::backdrop{background:#000a}.pair-header{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.pair-header h2{font-size:19px;margin:0}.pair-header p,.pair-hint{font-size:12px;color:var(--muted);margin:6px 0 0}.pair-mac{font-size:12px;text-align:center;color:var(--muted);margin:22px 0 16px}.pair-qr{display:block;margin:auto;max-width:100%;height:auto;border-radius:13px}.pair-status,.pair-hint{text-align:center}.pair-status{margin-top:18px;font-size:13px}.pair-success{text-align:center;padding:36px 0 24px}.pair-success>span{font-size:38px;color:#acd1b9}.pair-success h3{font-size:20px;margin-top:16px}.pair-success p{font-size:12px;color:var(--muted)}
  @media(max-width:1050px){.column-head,.agent-row{grid-template-columns:minmax(140px,1fr) 125px 55px 94px;gap:10px;padding-left:14px;padding-right:14px}.capability{font-size:10px}}
  @media(max-width:720px){.column-head{display:none}.agent-row{grid-template-columns:minmax(0,1fr) auto;gap:10px;padding:16px}.agent-identity{grid-row:1;grid-column:1}.agent-row>.btn{grid-row:1;grid-column:2}.capability{grid-row:2;grid-column:1;padding-left:46px}.counter{grid-row:2;grid-column:2;font-size:12px}.agent>details{padding-left:62px}.mac-line{flex-wrap:wrap}.device{padding:14px;gap:8px}}
</style>
