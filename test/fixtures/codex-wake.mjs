import { createInterface } from 'node:readline';
const mode = process.argv[2];
let reads = 0;
let pendingTurn;
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  const { id, method, params } = request;
  // The bridge's answer to an approval request: finish the turn and report the decision it received.
  if (!method && id === 'approval' && pendingTurn) {
    const { threadId, turn } = pendingTurn; pendingTurn = undefined;
    const text = request.result ? `Reviewed without running it (decision: ${request.result.decision}).` : 'unexpected';
    send({ method: 'item/completed', params: { threadId, turnId: turn.id, item: { type: 'agentMessage', text } } });
    return send({ method: 'turn/completed', params: { threadId, turn: { ...turn, status: 'completed' } } });
  }
  if (!method || id === undefined) return;
  if (method === 'initialize') return send({ id, result: {} });
  if (method === 'thread/resume' || method === 'thread/read') {
    if (method === 'thread/read') reads++;
    const busy = mode === 'busy' || (mode === 'busy-after-start' && reads > 1);
    const threadId = mode === 'replaced' && method === 'thread/resume' ? 'replacement' : params.threadId;
    const status = mode === 'unknown' && reads > 1 ? undefined : { type: busy ? 'active' : 'idle' };
    return send({id,result:{thread:{id:threadId,cwd:mode === 'wrong-cwd' ? '/' : process.cwd(),status}}});
  }
  if (method === 'turn/interrupt') return send({ id, result: {} });
  if (method !== 'turn/start') return;
  if (mode === 'expect-context') {
    const packet = JSON.parse(params.input[0].text.split('\n').at(-1));
    if (packet.wake_context?.task?.title_preview !== 'Codex fixture task' || packet.wake_context?.authority !== 'context_only' ||
        packet.work_preview?.requested_action !== 'Read the task' || packet.work_preview?.intent !== 'request' ||
        /claim_token|claim_deadline|PRIVATE_LONG_BODY|PRIVATE_EVIDENCE/.test(JSON.stringify(packet))) {
      return send({ id, error: { code: -32602, message: 'Unexpected delivery packet' } });
    }
  }
  const turn = { id: 'turn-1', status: 'completed' };
  const asks = { approval: ['item/commandExecution/requestApproval', { command: 'node --test slugify.test.js' }],
    'legacy-approval': ['execCommandApproval', { command: ['npm', 'test'] }], 'file-approval': ['item/fileChange/requestApproval', {}],
    'user-input': ['item/tool/requestUserInput', {}] };
  if (asks[mode]) {
    send({ id, result: { turn } });
    pendingTurn = { threadId: params.threadId, turn };
    return send({ id: 'approval', method: asks[mode][0], params: { threadId: params.threadId, turnId: turn.id, ...asks[mode][1] } });
  }
  if (mode === 'hang') return send({ id, result: { turn } });
  // Exercise completion notifications arriving before the request response.
  const answer = mode === 'receiver-check' ? params.input[0].text.match(/AGENT_BUS_CHECK_[0-9a-f-]{36}/)?.[0]
    : mode === 'echo-prompt' ? params.input[0].text : 'Handled test message.';
  if (!answer) return send({ id, error: { code: -32602, message: 'Missing diagnostic challenge' } });
  send({ method: 'item/completed', params: { threadId: 'unrelated', turnId: turn.id, item: { type: 'agentMessage', text: 'WRONG' } } });
  send({ method: 'item/completed', params: { threadId: params.threadId, turnId: turn.id, item: { type: 'agentMessage', text: answer } } });
  send({ method: 'turn/completed', params: { threadId: params.threadId, turn: { ...turn, status: mode === 'failed' ? 'failed' : 'completed' } } });
  send({ id, result: { turn } });
});
