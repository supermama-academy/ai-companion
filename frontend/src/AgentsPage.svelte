<script lang="ts">
  import { onMount } from 'svelte';
  import { toDataURL } from 'qrcode';
  import { relayRequest } from './api';
  import { tr } from './i18n';

  let status = $state<any>(null);
  let error = $state('');
  let busy = $state(false);
  let qr = $state('');
  async function refresh() {
    status = await relayRequest('/status');
    const net = status.network;
    qr = net.serving && net.connected ? await toDataURL(JSON.stringify({ version: 1,
      id: status.companion.id, name: status.companion.name, address: net.address, ip: net.ip }), { width: 260, margin: 2 }) : '';
  }
  async function act(path: string) {
    busy = true; error = '';
    try { if (path !== '/status-refresh') await relayRequest(path, true); await refresh(); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
    finally { busy = false; }
  }
  onMount(() => { void refresh().catch(e => { error = e.message; }); });
</script>

<div class="page-body relay-page">
  <div class="actions"><button class="btn" disabled={busy} onclick={() => act('/status-refresh')}>{$tr('agents.refresh')}</button></div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if status}
    <section class="connection">
      <div>
        <h2>{$tr('agents.connect')}</h2>
        <p>{status.network.connected ? $tr('agents.tailnetConnected') : status.network.error}</p>
        {#if status.network.address}<p class="address">{status.network.address}</p>{/if}
        {#if status.network.serving}
          <button class="btn" disabled={busy} onclick={() => act('/network/disable')}>{$tr('agents.stopSharing')}</button>
        {:else}
          <button class="btn primary" disabled={busy || !status.network.connected} onclick={() => act('/network/enable')}>{$tr('agents.startSharing')}</button>
        {/if}
      </div>
      {#if qr}<img src={qr} alt={$tr('agents.qrAlt')} width="260" height="260" />{/if}
    </section>
    <div class="agents">
      {#each status.harnesses as agent (agent.id)}
        <section class="agent">
          <div><h2>{agent.name}</h2><p>{agent.detected ? (agent.enabled ? $tr('agents.enabled') : $tr('agents.disabled')) : $tr('agents.notInstalled')}</p></div>
          <p>{agent.nativeAnswers ? $tr('agents.nativeAnswers') : $tr('agents.eventsOnly')}</p>
          <p class:failed={agent.nativeAnswerStatus === 'failed'}>
            {agent.nativeAnswerStatus === 'failed' ? $tr('agents.nativeFailed') : agent.nativeAnswerStatus === 'verified' ? $tr('agents.nativeVerified') : $tr('agents.nativeUnverified')}
          </p>
          <p>{agent.nativeAnswerReason}</p>
          {#if agent.installation}<p class="hint">{agent.installation.version || ''} · {agent.installation.path}</p>{/if}
          {#if agent.note}<p class="hint">{agent.note}</p>{/if}
          <div class="actions">
            <button class="btn" class:primary={!agent.enabled} disabled={busy || !agent.detected}
              onclick={() => act(`/integrations/${agent.id}/${agent.enabled ? 'disable' : 'enable'}`)}>
              {agent.enabled ? $tr('agents.disable') : agent.nativeAnswers ? $tr('agents.enable') : $tr('agents.enableActivity')}
            </button>
            <button class="btn" disabled={busy} onclick={() => act(`/integrations/${agent.id}/uninstall`)}>{$tr('agents.uninstall')}</button>
          </div>
        </section>
      {/each}
    </div>
    <section><h2>{$tr('agents.activity')}</h2><p>{status.history.length} {$tr('agents.events')}</p>
      <button class="btn" disabled={busy || !status.history.length} onclick={() => act('/clear')}>{$tr('agents.clear')}</button>
      {#each status.history.slice(0, 20) as event (event.id)}
        <details><summary>{event.harness} · {event.type} · {event.answerStatus || event.receivedAt}</summary><pre>{JSON.stringify(event, null, 2)}</pre></details>
      {/each}
    </section>
  {/if}
</div>

<style>
  .relay-page { display: grid; gap: 24px; }
  .connection { display: flex; justify-content: space-between; align-items: center; gap: 24px; flex-wrap: wrap; }
  .connection img { max-width: 100%; height: auto; border-radius: 12px; }
  .agents { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 16px; }
  .agent { border: 1px solid var(--border, #343d46); border-radius: 16px; padding: 20px; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; }
  h2 { margin: 0 0 12px; }
  .address, pre { overflow-wrap: anywhere; white-space: pre-wrap; }
  details { margin-top: 14px; }
  .failed, .error { color: var(--danger, #b6382b); }
</style>
