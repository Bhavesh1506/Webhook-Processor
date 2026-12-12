const el = id => document.getElementById(id);
const agents = [...document.querySelectorAll('[data-role]')];
const labels = [...document.querySelectorAll('.stats div')].map(node => node.firstChild);
const originalLabels = labels.map(node => node.textContent);
const agentNames = agents.map(node => node.textContent);
const paymentIntro = document.querySelector('.intro p').textContent;
const paymentFooter = el('source').textContent;
const isRepo = () => el('scenario').value === 'flask';
const roles = [
  ['The gatekeeper checks the seal on the message and makes sure every required detail is present.', 'POST /webhook · Raw-body HMAC-SHA256 and payment field validation.'],
  ['The archivist keeps a receipt for each message. Two copies with the same receipt number count as one event.', 'insert_event · SQLite enforces a unique event_id. Changed content under the same ID returns 409.'],
  ['The worker picks up saved messages. If a job fails, the worker undoes any partial change and schedules another attempt.', 'process_event · BEGIN IMMEDIATE, recheck eligibility, then use a savepoint for the order update.'],
  ['The treasurer shows the final order record. A refund updates the same order. A job that keeps failing is set aside for review.', 'The orders row and event completion marker commit together. Terminal failures are recorded in dead_letters.']
];
const scenes = {
  arrive: [0,'Payment message arrives','A customer paid ₹499 for a book. The payment company sends a message asking the shop to update its order.', 'A sample payment.captured event arrives for book_42. The replay starts before verification.'],
  verify: [0,'Signature verified','The gatekeeper checks the message’s seal. The signature matches and all the required details are present.', 'The verifier checks the original bytes with the sample secret. validate_event normalizes occurred_at to UTC.'],
  reject: [0,'Message rejected','The seal does not match. The gatekeeper refuses the message. Nothing is saved and the order stays unchanged.', 'Signature verification failed before ingestion. No receipt or worker job exists.'],
  save: [1,'Receipt saved','The archivist saves a receipt and tells the sender it arrived safely. The order is still waiting for the worker.', 'insert_event commits a received row. HTTP 202 acknowledges durable storage.'],
  skip: [1,'Duplicate skipped','The same message arrives again. The archivist finds the original receipt and keeps just one job for the worker.', 'ON CONFLICT(event_id) finds an identical payload. The duplicate counter increments in the same transaction.'],
  work: [2,'Worker picks up the job','The worker checks whether anyone has already handled this receipt before changing the order.', 'At the start of the attempt, process_event acquires the SQLite writer lock and rechecks status and retry eligibility.'],
  wait: [2,'Waiting to retry','The worker could not save the change. The receipt is safe. The next attempt can start in {delay}.', 'The simulated failure rolls back to payment_effect. SQLite stores the failed attempt and a retry deadline.'],
  paid: [3,'Order marked paid','The shop now sees the ₹499 order as paid. The worker has finished handling the receipt.', 'One transaction committed orders.status = paid and events.status = processed.'],
  dead: [3,'Needs human review','Three attempts failed. The receipt is set aside for investigation. The shop still needs to confirm the order.', 'The third failure commits a dead_letters record and a dead_lettered event. Automatic retries stop.'],
  refund: [1,'Refund receipt saved','The customer returned the book. A new receipt for the refund refers to the same order, which still shows paid.', 'The replay inserts a validated payment.refunded event with a new ID and later occurrence time.'],
  refunded: [3,'Order marked refunded','The worker records the refund. The shop has two receipts for one order, and its latest status is refunded.', 'The worker permits paid → refunded and commits the new state with the second event’s processed marker.']
};
let frames = [], index = 0, timer, technical = false, requestId = 0;
function fields(target, values) {
  target.replaceChildren();
  for (const [label,value] of Object.entries(values)) {
    const dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value ?? '—';
    target.append(dt,dd);
  }
}
function heading(frame) {
  if (frame.data) return frame.title;
  if (frame.stage === 'work' && frame.failures) return 'Retry ' + frame.failures + ' begins';
  return scenes[frame.stage][1];
}
function render() {
  const frame = frames[index];
  if (!frame) return;
  const [role,,story,engineering] = frame.data
    ? [frame.agent,frame.title,frame.story,frame.technical] : scenes[frame.stage];
  const agent = agents[role];
  agents.forEach(node => node.classList.toggle('active',node === agent));
  el('letter').style.left = agent.style.left;
  el('letter').style.top = (parseInt(agent.style.top) - 4) + '%';
  el('step').textContent = 'Step ' + (index+1) + ' of ' + frames.length + ' · ' + agent.textContent;
  el('title').textContent = heading(frame);
  el('story').textContent = technical ? engineering : story.replace('{delay}',frame.failures === 1 ? '1 second' : '2 seconds');
  if (frame.data) {
    el('messages').textContent = index >= 1 ? frame.data.files.length : '–';
    el('duplicates').textContent = index >= 3 ? frame.passed + ' / ' + frame.data.checks.length : '–';
    el('order').textContent = index === 4 ? 'Merged' : 'Proposed';
  } else {
    el('messages').textContent = Math.max(1,frame.metrics.received + frame.metrics.duplicates_skipped);
    el('duplicates').textContent = frame.metrics.duplicates_skipped;
    el('order').textContent = frame.order === 'paid' ? 'Paid' : frame.order === 'refunded' ? 'Refunded' : 'No record';
  }
  el('position').value = index;
  el('back').disabled = index === 0;
  el('next').disabled = index === frames.length-1;
  el('play').textContent = timer ? 'Ⅱ  Pause' : el('next').disabled ? '↻  Replay' : '▶  Play';
  el('steps').hidden = technical;
  el('inspection').hidden = !technical;
  el('details').setAttribute('aria-pressed',String(technical));
  el('guide').setAttribute('aria-pressed',String(!technical));
  [...el('steps').children].forEach((node,i) => {
    node.setAttribute('aria-current', i === index ? 'step' : 'false');
    node.classList.toggle('done',i < index);
    node.firstChild.textContent = i < index ? '✓' : String(i+1);
  });
  fields(el('fields'),frame.values ?? {'Result':frame.result,'Event ID':frame.message.event_id,'Event state':frame.event,
    'Order state':frame.order,'Failed attempts':frame.failures,'Next retry (UTC)':frame.next_attempt_at,
    'Unique receipts':frame.metrics.received,'Processed':frame.metrics.processed,'Dead letters':frame.metrics.dead_lettered});
  document.querySelector('summary').textContent = frame.data ? 'Files and check results' : 'Event JSON';
  el('payload').textContent = JSON.stringify(frame.data ?? frame.message,null,2);
}
function pause() {
  clearInterval(timer);
  timer = null;
}
function jump(i) {
  pause();
  index = i;
  render();
}
function play() {
  if (!frames.length) return;
  if (timer) return jump(index);
  if (index === frames.length-1) index = 0;
  timer = setInterval(() => {
    index++;
    if (index === frames.length-1) pause();
    render();
  }, 4800 / parseFloat(el('speed').value));
  render();
}
async function load() {
  const id = ++requestId;
  const repo = isRepo();
  const url = new URL(location.href);
  if (repo) url.searchParams.set('repo','flask');
  else url.searchParams.delete('repo');
  history.replaceState(null,'',url);
  document.querySelector('h1').textContent = repo ? 'Flask · Pull request #6168' : 'Payment journey';
  document.querySelector('.intro p').textContent = repo ? 'Follow a real change to pallets/flask, from proposal to merge.' : paymentIntro;
  document.title = 'Webhook Kingdom · ' + document.querySelector('h1').textContent;
  el('live').hidden = repo;
  document.querySelector('nav a').href = repo ? 'https://github.com/pallets/flask/pull/6168' : '/docs';
  document.querySelector('nav a').textContent = repo ? 'View on GitHub ↗' : 'API docs ↗';
  agents.forEach((node,i) => node.textContent = repo ? ['Scout','Archivist','Inspector','Steward'][i] : agentNames[i]);
  labels.forEach((node,i) => node.textContent = repo ? ['Files changed','Checks passed','PR status'][i] : originalLabels[i]);
  el('source').textContent = repo ? 'Reading public GitHub data…' : paymentFooter;
  pause();
  frames = [];
  el('steps').replaceChildren();
  el('inspection').hidden = true;
  el('step').textContent = 'Demo scenario';
  el('title').textContent = 'Loading…';
  el('story').textContent = '';
  for (const key of ['messages','duplicates','order']) el(key).textContent = '–';
  for (const key of ['back','next','play','position']) el(key).disabled = true;
  try {
    let data;
    if (repo) {
      const run = await flaskRun();
      if (id !== requestId) return;
      el('source').textContent = (run.live ? 'Fetched from GitHub' : 'Saved GitHub snapshot · December 12, 2026') +
        ' · Read-only replay of pallets/flask #6168. Select an agent to inspect its role.';
      data = repoFrames(run);
    } else {
      const response = await fetch('/walkthrough/' + el('scenario').value);
      if (!response.ok) throw Error();
      data = await response.json();
    }
    if (id !== requestId) return;
    frames = data;
    frames.forEach((frame,i) => {
      const button = document.createElement('button');
      button.append(document.createElement('span'),heading(frame));
      button.onclick = () => jump(i);
      el('steps').append(button);
    });
    el('play').disabled = el('position').disabled = false;
    el('position').max = frames.length-1;
    jump(0);
  } catch {
    if (id !== requestId) return;
    el('title').textContent = 'Demo unavailable';
    el('story').textContent = 'Check the FastAPI server and reload this page.';
  }
}
el('scenario').onchange = load;
el('play').onclick = play;
el('back').onclick = () => jump(index-1);
el('next').onclick = () => jump(index+1);
el('position').oninput = e => jump(Number(e.target.value));
el('speed').onchange = () => { if (timer) { pause(); play(); } };
el('guide').onclick = () => { technical = false; jump(index); };
el('details').onclick = () => { technical = true; jump(index); };
agents.forEach((button,i) => button.onclick = () => {
  jump(index);
  el('agent').textContent = button.textContent;
  const role = (isRepo() ? repoRoles : roles)[i];
  el('job').textContent = role[0];
  el('code').textContent = role[1];
  el('info').showModal();
});
el('live').onclick = () => { jump(index); el('monitor').showModal(); };
let refresh;
el('monitor').onclose = () => {
  refresh?.abort();
  el('token').value = el('notice').textContent = '';
  el('counts').replaceChildren();
};
el('login').onsubmit = async e => {
  e.preventDefault();
  refresh?.abort();
  refresh = new AbortController();
  const {signal} = refresh;
  el('counts').replaceChildren();
  el('notice').textContent = 'Checking…';
  try {
    const response = await fetch('/metrics',{signal, cache:'no-store',headers:{Authorization:'Bearer ' + el('token').value}});
    if (response.status === 401) throw Error('Check the operator token configured on the server.');
    if (!response.ok) throw Error();
    const data = await response.json();
    if (signal.aborted) return;
    fields(el('counts'),{'Unique receipts':data.received,'Duplicates skipped':data.duplicates_skipped,
      'Processed':data.processed,'Waiting to retry':data.failed,'Needs review':data.dead_lettered});
    el('notice').textContent = 'Snapshot at ' + new Date().toLocaleTimeString();
  } catch (error) {
    if (!signal.aborted) el('notice').textContent = error.message.startsWith('Check') ? error.message : 'Could not load metrics.';
  }
};
if (new URLSearchParams(location.search).get('repo') === 'flask') el('scenario').value = 'flask';
load();
