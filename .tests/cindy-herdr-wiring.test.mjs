import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const main = readFileSync(new URL('../cindy-herdr/main.js', import.meta.url), 'utf8');
function host() {
  const calls = [], sent = [], listeners = [], timers = [];
  const fixture = { granted: true, automation: true };
  const change = { machine: 'dev', machineLabel: 'Build', session: 'suite', workspace_id: 'w1',
    workspaceLabel: 'Project', agentLabel: 'Agent', terminal_id: 'T', kind: 'blocked',
    text: 'private-screen-fixture', title: 'private-title-fixture' };
  const box = vm.createContext({
    BroadcastChannel: class { addEventListener() {} postMessage() {} },
    fetch: async () => ({ ok: true, json: async () => ({ herdrSubscribed: false, herdrScheduleId: 'S1' }) }),
    setTimeout: (fn, delay) => { const t = {fn,delay}; timers.push(t); return t; },
    clearTimeout: () => {},
    cindy: {
      onHostMessage: fn => listeners.push(fn),
      request: async () => ({context:{locale:'en'}}),
      send: async msg => sent.push(msg),
      node: { request: async ({method,params}) => {
        calls.push({method,params});
        const rs = method === 'herdr/watch-wake' ? { authorized: fixture.granted && fixture.automation }
          : method === 'herdr/watch-receipt' ? { automation: fixture.automation, changes: fixture.granted ? [change] : [] }
          : {};
        return {ok:true,result:rs};
      } },
      host: { call: async (_tool, method) => {
        calls.push({method});
        const data = method === 'schedule_get' ? { id:'S1', manual:true, status:'active', prompt:fixture.prompt } : {};
        return {content:[{type:'text',text:JSON.stringify({ok:true,data})}]};
      } }
    }
  });
  vm.runInContext(main,box);
  fixture.prompt = vm.runInContext("AUTOMATION_PROMPT_DEFAULT + '\\n\\n' + AUTOMATION_MARK",box);
  async function event(receipt) {
    for (const listener of listeners) await listener({ type:'event', name:'node-notification', method:'herdr/remote-change', params:{receipt} });
  }
  return {calls,sent,timers,fixture,event,box};
}
test('remote host notification includes only bounded approved metadata, wakes an existing read-only schedule', async () => {
  const h = host();
  await h.event('e1');
  assert.equal(h.sent.filter(x => x.type === 'notify').length, 1);
  assert.match(h.sent.find(x=>x.type==='notify').text, /Build.*Project.*Agent/);
  assert.doesNotMatch(JSON.stringify(h.sent), /private-/);
  assert.ok(h.sent.some(x=>x.type==='badge'));
  assert.deepEqual(h.calls.filter(x=>x.method.startsWith('schedule_')).map(x=>x.method), ['schedule_get','schedule_run_now']);
  assert.ok(!h.calls.some(x=>/send|compose|tmux|automation_setup/.test(x.method)));
  await h.event('e2');
  assert.equal(h.calls.filter(x=>x.method==='schedule_run_now').length, 1);
  h.fixture.granted=false;
  await h.timers.at(-1).fn();
  assert.equal(h.calls.filter(x=>x.method==='schedule_run_now').length, 1);
  await h.event('revoked');
  assert.equal(h.sent.filter(x=>x.type==='notify').length, 2);
});
test('remote events never create a schedule or dispatch custom local-control automations', async () => {
  for (const mode of ['custom','no_grant','notifications_only']) {
    const h=host();
    if(mode==='custom') h.fixture.prompt='custom local write instruction';
    if(mode==='no_grant') h.fixture.granted=false;
    if(mode==='notifications_only') h.fixture.automation=false;
    await h.event('e');
    assert.ok(!h.calls.some(x=>['schedule_run_now','schedule_create','schedule_update','schedule_delete'].includes(x.method)));
    assert.equal(h.sent.some(x=>x.type==='notify'),mode!=='no_grant');
  }
});
test('local panel mutations reject new qualified remote identities at the main boundary', async () => {
  const h=host();
  for (const action of ['send','focus','close','prompt','tmux_send','setup_automation']) {
    await assert.rejects(h.box.handlePanelRequest({action,machineId:'one',pane_id:'w1:p1',text:'test'}));
    await assert.rejects(h.box.handlePanelRequest({action,params:{binding:'stale'}}));
  }
  assert.ok(!h.calls.some(x=>/herdr\/request|tmux\/send/.test(x.method)));
});
test('panel translates only known read-only actions and preserves all selector components', async () => {
  const h = host();
  h.box.cindy.node.request = async ({ method, params }) => {
    h.calls.push({ method, params });
    return { ok:true, result: { machine: params.machine, session:params.session,binding:params.binding,snapshot:{},truncated:false } };
  };
  const id = {machineId:'A',sessionId:'session',binding:'binding'};
  const snap=await h.box.handlePanelRequest({action:'machineRefresh', ...id, watchedOnly:true});
  assert.equal(snap.machine,'A'); assert.equal(snap.binding,id.binding);
  const r=await h.box.handlePanelRequest({action:'machineReadPane', ...id, paneId:'p1',terminalId:'t1',text:'not-sent'});
  assert.equal(r.machine,'A');
  const last=h.calls.at(-1);
  assert.equal(last.method,'herdr/watch-read');
  assert.equal(last.params.terminal_id,'t1');
  assert.equal(last.params.session,'session');
  assert.ok(!('text' in last.params));
});
