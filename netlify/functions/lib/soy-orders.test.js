const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SOY_ORDER_TIMEOUT_MS, isGoldOrder, notifySoyOrder, soyOrdersUrl } = require('./soy-orders');

const GOLD_PRODUCT_IDS = ['prod_gold_1m', 'prod_gold_12m'];
const BASE_URL = 'https://soy.devschile.cl';
const TOKEN = 'soy-orders-test-token';

function env(overrides = {}) {
  return {
    SOY_MEMBERS_API_URL: BASE_URL,
    SOY_ORDERS_TOKEN: TOKEN,
    SOY_GOLD_PRODUCT_IDS: GOLD_PRODUCT_IDS.join(','),
    ...overrides,
  };
}

function order(overrides = {}) {
  return {
    id: 'adc3c11d-4514-43c4-a23f-5eb55926ab3b',
    mp_payment_id: '194146006689',
    items: [{ product_id: 'prod_gold_1m', quantity: 1 }],
    ...overrides,
  };
}

/** A fetch double that records calls and answers whatever `respond` decides. */
function fakeFetch(respond = () => ({ status: 200, json: { ok: true, applied: true } })) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const call = {
      url: String(url),
      method: init?.method,
      headers: init?.headers,
      body: init?.body ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const reply = respond(call, calls.length);
    if (reply instanceof Error) throw reply;
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.json,
    };
  };
  return { calls, fetchImpl };
}

test('soyOrdersUrl: normaliza la base y apunta a la ruta de escritura', () => {
  assert.equal(soyOrdersUrl(env()), 'https://soy.devschile.cl/api/tienda/orders');
  assert.equal(
    soyOrdersUrl({ ...env(), SOY_MEMBERS_API_URL: 'https://soy.devschile.cl///' }),
    'https://soy.devschile.cl/api/tienda/orders',
  );
});

test('isGoldOrder: detecta la membresia por id de producto configurado', () => {
  assert.equal(isGoldOrder(order(), env()), true);
  assert.equal(isGoldOrder(order({ items: [{ product_id: 'other', quantity: 2 }] }), env()), false);
  // Una orden mezta (stickers + membresia) tambien debe avisar.
  assert.equal(
    isGoldOrder(
      order({
        items: [
          { product_id: 'sticker_pack', quantity: 1 },
          { product_id: 'prod_gold_12m', quantity: 1 },
        ],
      }),
      env(),
    ),
    true,
  );
  // Los ids se comparan sin espacios ni mayusculas.
  assert.equal(
    isGoldOrder(order(), { ...env(), SOY_GOLD_PRODUCT_IDS: ' prod_gold_1m , PROD_gold_12m ' }),
    true,
  );
});

test('isGoldOrder: sin configuracion no hay orden que entregue Gold', () => {
  for (const value of [undefined, '', '   ', ',']) {
    assert.equal(isGoldOrder(order(), { ...env(), SOY_GOLD_PRODUCT_IDS: value }), false);
  }
});

test('notifySoyOrder: POSTea solo el id del pago, con el token dedicado', async () => {
  const { calls, fetchImpl } = fakeFetch();
  const result = await notifySoyOrder(order(), { env: env(), fetch: fetchImpl });

  assert.deepEqual(result, { skipped: false, status: 200 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://soy.devschile.cl/api/tienda/orders');
  assert.equal(calls[0].method, 'POST');
  // Los encabezados HTTP no distinguen mayúsculas.
  const header = (name) =>
    Object.entries(calls[0].headers).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  assert.equal(header('content-type'), 'application/json');
  assert.equal(header('authorization'), `Bearer ${TOKEN}`);
  // Solo viaja el id: Soy relee el pago en MercadoPago y no confia en el resto.
  assert.deepEqual(calls[0].body, { paymentId: '194146006689' });
});

test('notifySoyOrder: no llama a Soy cuando la orden no lleva membresia', async () => {
  const { calls, fetchImpl } = fakeFetch();
  const result = await notifySoyOrder(order({ items: [{ product_id: 'other', quantity: 1 }] }), {
    env: env(),
    fetch: fetchImpl,
  });
  assert.deepEqual(result, { skipped: 'not_gold_order' });
  assert.equal(calls.length, 0);
});

test('notifySoyOrder: no llama a Soy sin token ni sin id de pago', async () => {
  const { calls, fetchImpl } = fakeFetch();

  assert.deepEqual(
    await notifySoyOrder(order(), { env: { ...env(), SOY_ORDERS_TOKEN: '' }, fetch: fetchImpl }),
    {
      skipped: 'not_configured',
    },
  );
  assert.deepEqual(
    await notifySoyOrder(order({ mp_payment_id: '' }), { env: env(), fetch: fetchImpl }),
    {
      skipped: 'no_payment_id',
    },
  );
  assert.deepEqual(
    await notifySoyOrder(order({ mp_payment_id: null }), { env: env(), fetch: fetchImpl }),
    {
      skipped: 'no_payment_id',
    },
  );
  assert.equal(calls.length, 0);
});

test('notifySoyOrder: nunca lanza; reporta cada estado que Soy puede responder', async () => {
  const cases = [
    [
      { status: 401, json: {} },
      { skipped: false, status: 401 },
    ],
    [
      { status: 409, json: { statusMessage: 'pago_no_aprobado' } },
      { skipped: false, status: 409 },
    ],
    [
      { status: 502, json: {} },
      { skipped: false, status: 502 },
    ],
    [new Error('fetch failed'), { skipped: false, status: 0 }],
  ];
  for (const [reply, expected] of cases) {
    const { fetchImpl } = fakeFetch(() => reply);
    assert.deepEqual(await notifySoyOrder(order(), { env: env(), fetch: fetchImpl }), expected);
  }
});

test('notifySoyOrder: expira si Soy no responde', async () => {
  const { fetchImpl } = fakeFetch();
  const seen = [];
  const hanging = async (url, init) => {
    seen.push(init.signal);
    // Simula un cuelgue: nunca resuelve hasta que aborten la señal.
    await new Promise((resolve, reject) =>
      init.signal.addEventListener('abort', () => reject(init.signal.reason)),
    );
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const result = await notifySoyOrder(order(), { env: env(), fetch: hanging, timeoutMs: 20 });
  assert.deepEqual(result, { skipped: false, status: 0 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].aborted, true);
});

test('SOY_ORDER_TIMEOUT_MS es un acote util para un webhook', () => {
  assert.ok(SOY_ORDER_TIMEOUT_MS > 0 && SOY_ORDER_TIMEOUT_MS <= 10_000);
});

test('notifySoyOrder: nunca lanza aunque el entorno este roto', async () => {
  const { fetchImpl } = fakeFetch();
  for (const broken of [undefined, null, {}, { fetch: undefined }]) {
    // Debe resolverse (no lanzar) aunque falte cualquier pieza del entorno.
    const result = await notifySoyOrder(order(), { env: broken, fetch: fetchImpl });
    assert.ok(result && typeof result === 'object');
    assert.ok('skipped' in result || 'status' in result);
  }
});
