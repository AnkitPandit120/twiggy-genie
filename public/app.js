const byId = id => document.getElementById(id);
const money = amount => `₹${amount.toLocaleString('en-IN')}`;
const account = byId('account-dialog');
const accountForm = byId('account-form');
const composer = byId('composer');
const mcpDialog = byId('mcp-dialog');
const messages = byId('messages');

let profile;
let accountMode = 'demo';
let busy = false;
let demoPending;
let cart = { items: [], total: 0 };
let orders = [];

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

async function api(path, method = 'GET', payload) {
  const response = await fetch(path, {
    method,
    ...(payload == null ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Something went wrong.');
  return data;
}

function renderCart(next) {
  cart = next;
  const count = cart.items.reduce((total, item) => total + item.quantity, 0);
  byId('item-count').textContent = count;
  byId('cart-empty').hidden = count > 0;
  byId('cart-lines').replaceChildren(...cart.items.map(item => {
    const line = element('div', 'cart-line');
    const details = element('div');
    details.append(element('strong', '', `${item.quantity} × ${item.name}`),
      element('small', '', `${item.restaurant_name} · ${item.eta_minutes} min`));
    line.append(details, element('strong', '', money(item.quantity * item.price)));
    return line;
  }));
  byId('total').textContent = money(cart.total);
  byId('clear').hidden = !count;
  byId('clear').disabled = busy;
  byId('preview').disabled = !count || busy;
}

function renderOrders(next) {
  orders = next;
  byId('orders-card').hidden = orders.length === 0;
  byId('orders').replaceChildren(...orders.slice(0, 5).map(order => {
    const line = element('div', 'order');
    const track = element('button', 'text-button', `Track ${order.id}`);
    track.type = 'button';
    track.addEventListener('click', () => send(`track order ${order.id}`));
    line.append(track, element('span', '', `${order.status.toLowerCase().replaceAll('_', ' ')} · ${money(order.total)}`));
    return line;
  }));
}

async function hydrate() {
  byId('city').textContent = profile?.city ?? 'Bengaluru';
  byId('account-button').textContent = profile ? 'Profile' : 'Sign in';
  if (!profile) {
    renderCart({ items: [], total: 0 });
    renderOrders([]);
    return;
  }
  await Promise.all([api('/api/cart').then(renderCart), api('/api/orders').then(renderOrders)]);
}

function addMessage(text, className = '') {
  const item = element('p', `turn ${className}`, text);
  messages.append(item);
  return item;
}

function updateTrace(trace, event) {
  if (event.status === 'running') {
    const chip = element('span', 'tool-chip', `${event.name} …`);
    chip.dataset.tool = event.name;
    trace.append(chip);
    return;
  }
  const chip = [...trace.children].reverse().find(child => child.dataset.tool === event.name && !child.dataset.status);
  if (chip) {
    chip.dataset.status = event.status;
    chip.textContent = `${event.name} ${event.status === 'done' ? '✓' : '· blocked'}`;
  }
}

async function ensureDemo() {
  if (profile) return;
  if (!demoPending) {
    demoPending = api('/api/demo', 'POST', { city: byId('city').textContent, diet: 'nonveg' })
      .then(async result => {
        profile = result.profile;
        await hydrate();
      })
      .finally(() => { demoPending = null; });
  }
  await demoPending;
}

async function send(text) {
  if (busy || !text.trim()) return;
  busy = true;
  byId('send').disabled = true;
  renderCart(cart);
  addMessage(text, 'user');
  byId('message').value = '';
  const trace = element('div', 'tool-trace');
  messages.append(trace);
  const thinking = addMessage('Genie is checking…');
  thinking.scrollIntoView({ block: 'nearest' });
  try {
    await ensureDemo();
    const response = await fetch('/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ message: text }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    let buffer = '';
    let finished = false;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines.filter(Boolean)) {
        const event = JSON.parse(line);
        if (event.type === 'tool') updateTrace(trace, event);
        if (event.type === 'error') throw new Error(event.message);
        if (event.type === 'result') {
          finished = true;
          thinking.textContent = event.message;
          renderCart(event.cart);
          if (event.order) renderOrders(await api('/api/orders'));
        }
      }
    }
    if (!finished) throw new Error('The connection closed before Genie could reply.');
  } catch (error) {
    thinking.classList.add('error');
    thinking.textContent = error.message;
  } finally {
    if (!trace.children.length) trace.remove();
    busy = false;
    renderCart(cart);
    byId('send').disabled = false;
    thinking.scrollIntoView({ block: 'nearest' });
  }
}

function setMode(mode) {
  accountMode = mode;
  byId('account-title').textContent = mode === 'profile' ? 'Your profile' : mode === 'login' ? 'Sign in' : mode === 'signup' ? 'Create an account' : 'Set up your demo';
  byId('credentials').hidden = !['login', 'signup'].includes(mode);
  accountForm.elements.email.required = !byId('credentials').hidden;
  accountForm.elements.password.required = !byId('credentials').hidden;
  accountForm.elements.password.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  byId('profile-fields').hidden = mode === 'login';
  byId('logout').hidden = mode !== 'profile';
  byId('profile-modes').hidden = mode === 'profile';
  byId('save-account').textContent = { profile: 'Save profile', demo: 'Start demo', signup: 'Create account', login: 'Sign in' }[mode];
  byId('account-error').textContent = '';
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
}

function openAccount(fallback) {
  setMode(profile ? 'profile' : fallback);
  accountForm.reset();
  if (profile) {
    for (const name of ['city', 'diet', 'address', 'budget']) accountForm.elements[name].value = profile[name];
    for (const input of accountForm.querySelectorAll('[name=allergens]')) input.checked = profile.allergens.includes(input.value);
  }
  account.showModal();
}

function submittedProfile(data) {
  return { city: data.get('city'), diet: data.get('diet'), address: data.get('address'),
    budget: Number(data.get('budget')), allergens: data.getAll('allergens') };
}

accountForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = byId('save-account');
  button.disabled = true;
  byId('account-error').textContent = '';
  const form = new FormData(accountForm);
  const values = submittedProfile(form);
  const login = { email: form.get('email'), password: form.get('password') };
  try {
    if (accountMode === 'profile') {
      profile = await api('/api/profile', 'PUT', values);
      messages.replaceChildren();
    } else {
      const payload = accountMode === 'login' ? login : accountMode === 'signup' ? { ...login, profile: values } : values;
      profile = (await api(`/api/${accountMode}`, 'POST', payload)).profile;
      messages.replaceChildren();
    }
    await hydrate();
    account.close();
  } catch (error) {
    byId('account-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

byId('logout').addEventListener('click', async () => {
  try {
    await api('/api/logout', 'POST');
    profile = null;
    messages.replaceChildren();
    await hydrate();
    account.close();
  } catch (error) {
    byId('account-error').textContent = error.message;
  }
});
byId('account-button').addEventListener('click', () => openAccount('login'));
byId('settings-button').addEventListener('click', () => openAccount('demo'));
for (const button of document.querySelectorAll('[data-mode]')) button.addEventListener('click', () => setMode(button.dataset.mode));
for (const button of document.querySelectorAll('.close-dialog')) button.addEventListener('click', () => button.closest('dialog').close());
for (const button of document.querySelectorAll('.prompt')) button.addEventListener('click', () => send(button.dataset.message));

byId('preview').addEventListener('click', () => send('Preview cart'));
byId('clear').addEventListener('click', () => send('Clear cart'));
composer.addEventListener('submit', event => { event.preventDefault(); send(byId('message').value); });
byId('message').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    composer.requestSubmit();
  }
});

byId('mcp-button').addEventListener('click', async () => {
  byId('mcp-url').value = `${location.origin}/mcp`;
  byId('mcp-token').value = '';
  byId('mcp-token').type = 'password';
  byId('mcp-result').textContent = 'Creating token…';
  byId('copy-mcp').disabled = true;
  mcpDialog.showModal();
  try {
    await ensureDemo();
    byId('mcp-token').value = (await api('/api/mcp/token', 'POST')).token;
    byId('mcp-token').type = 'text';
    byId('copy-mcp').disabled = false;
    byId('mcp-result').textContent = '';
  } catch (error) {
    byId('mcp-result').textContent = error.message;
  }
});
byId('copy-mcp').addEventListener('click', async () => {
  const headers = { Authorization: `Bearer ${byId('mcp-token').value}` };
  const mcpServers = { 'twiggy-genie': { url: byId('mcp-url').value, headers } };
  try {
    await navigator.clipboard.writeText(JSON.stringify({ mcpServers }, null, 2));
    byId('mcp-result').textContent = 'Configuration copied.';
  } catch {
    byId('mcp-result').textContent = 'Clipboard unavailable. Copy the endpoint and token from the fields.';
  }
});

async function start() {
  const options = await api('/api/options');
  for (const city of options.cities) accountForm.elements.city.add(new Option(city, city));
  for (const name of options.allergens) {
    const label = element('label');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.name = 'allergens';
    checkbox.value = name;
    label.append(checkbox, document.createTextNode(name.replaceAll('_', ' ')));
    byId('allergies').append(label);
  }
  const session = await fetch('/api/profile');
  if (session.ok) profile = await session.json();
  await hydrate();
}
start().catch(() => addMessage('The service is unavailable. Reload to try again.', 'error'));
setInterval(() => {
  if (!profile || !orders.some(order => !['DELIVERED', 'CANCELED'].includes(order.status))) return;
  api('/api/orders').then(renderOrders).catch(() => {});
}, 12_000);
