import { handler, matchOpenOrder, matchShippedOrder } from './index.ts';

const project = 'https://test.supabase.co';
const itemId = 'a67b319e-73b7-4816-9e10-89bf191fca46';
const worker = 'a4ee019c-ae57-46ce-a59e-4c9372406516';
const asin = 'B07216NYPP';
const sku = '2490-AAAA-20261110-50';
const alias = '123456789';
const bought = Date.parse('2025-11-10T00:00:00+09:00');

const amazonOrder = {
  orderId: '000-1234567-1234567', createdTime: '2025-11-12T01:00:00Z',
  salesChannel: { marketplaceId: 'A1VC38T7YXB528' },
  fulfillment: { fulfilledBy: 'MERCHANT', fulfillmentStatus: 'UNSHIPPED',
    shipByWindow: { latestDateTime: '2025-11-13T08:00:00Z' } },
  orderItems: [{ orderItemId: 'test-line', product: { asin, sellerSku: alias }, quantityOrdered: 1 }],
  recipient: { deliveryAddress: { addressLine1: 'PRIVATE-ADDRESS' } },
  buyer: { name: 'PRIVATE-BUYER' },
};

const shippedOrder = {
  ...amazonOrder,
  fulfillment: { ...amazonOrder.fulfillment, fulfillmentStatus: 'SHIPPED' },
  orderItems: [{ ...amazonOrder.orderItems[0], fulfillment: { quantityFulfilled: 1, quantityUnfulfilled: 0 } }],
  packages: [{ carrier: 'ヤマト運輸', trackingNumber: '123456789012', shipTime: '2025-11-15T22:00:00Z',
    packageStatus: { status: 'PENDING' }, packageItems: [{ orderItemId: 'test-line', quantity: 1 }],
    shipFromAddress: { addressLine1: 'PRIVATE-FROM' } }],
};

function assert(value: unknown, message: string) {
  if (!value) throw new Error(message);
}

Deno.test('matches only the exact marketplace, fulfillment, ASIN and historical SKU, including open items on partially shipped orders', () => {
  const match = (order: unknown) => matchOpenOrder(order, new Set([sku, alias]), asin, bought);
  const fulfillment = { ...amazonOrder.fulfillment, fulfillmentStatus: 'PARTIALLY_SHIPPED' };
  const [line] = amazonOrder.orderItems;
  assert(match(amazonOrder)[0]?.amazonSku === alias, 'Historical SKU did not match');
  assert(!match({ ...amazonOrder, salesChannel: { marketplaceId: 'other' } }).length, 'Wrong country matched');
  assert(!match({ ...amazonOrder, fulfillment: { ...fulfillment, fulfilledBy: 'AMAZON' } }).length, 'FBA matched');
  assert(!match({ ...amazonOrder, fulfillment: { ...fulfillment, fulfillmentStatus: 'CANCELLED' } }).length, 'Cancelled order matched');
  assert(!match({ ...amazonOrder, orderItems: [{ ...line, product: { ...line.product, asin: 'B00NOTMINE' } }] }).length, 'Wrong ASIN matched');
  assert(!match({ ...amazonOrder, fulfillment }).length, 'Partial order matched without item-level quantity');
  assert(match({ ...amazonOrder, fulfillment, orderItems: [{ ...line, fulfillment: { quantityUnfulfilled: 1 } }] }).length === 1, 'Unshipped item missed');
  assert(!match({ ...amazonOrder, orderItems: [{ ...line, cancellation: { cancellationRequest: { requester: 'BUYER' } } }] }).length, 'Cancel-requested line matched');
  assert(match({ ...amazonOrder, orderItems: [{ ...line, cancellation: {} }] }).length === 1, 'Empty cancellation block excluded');
});

for (const scenario of ['amazon-1', 'amazon-2', 'anonymous', 'other-worker', 'shipped', 'two-matches', 'no-order', 'already-shipped', 'already-two']) {
  Deno.test('self-shipping lookup ' + scenario, async () => {
    const env: Record<string, string> = {
      SUPABASE_URL: project, SUPABASE_ANON_KEY: 'anon-fixture',
      AMAZON_SELLER_ID: 'A1WI3OGPE43N2T', AMAZON_LWA_CLIENT_ID: 'one', AMAZON_LWA_CLIENT_SECRET: 'one', AMAZON_LWA_REFRESH_TOKEN: 'one',
      AMAZON_2_SELLER_ID: 'A3E7BXJWH9TP11', AMAZON_2_LWA_CLIENT_ID: 'two', AMAZON_2_LWA_CLIENT_SECRET: 'two', AMAZON_2_LWA_REFRESH_TOKEN: 'two',
    };
    const previous = Object.entries(env).map(([key, value]) => {
      const old = Deno.env.get(key);
      Deno.env.set(key, value);
      return [key, old] as const;
    });
    const original = globalThis.fetch;
    let searched = 0;
    try {
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const json = (data: unknown) => Promise.resolve(Response.json(data));
        if (url.pathname === '/auth/v1/user') return json({ id: worker });
        if (url.pathname.endsWith('/current_staff_id')) return json(worker);
        if (url.pathname.endsWith('/staff')) return json([{ role: 'deliverer', is_active: true }]);
        if (url.pathname.endsWith('/items')) return json([{
          sku, asin, purchased_at: '2025-11-10', status: '取引中', is_accessory: false,
          sales_channel: scenario === 'amazon-1' ? '自己発送1' : '自己発送2',
          shipped_on: scenario === 'shipped' ? '2025-11-13' : null,
          deliverer_id: scenario === 'other-worker' ? itemId : worker,
        }]);
        if (url.pathname.endsWith('/item_sku_aliases')) {
          assert(url.searchParams.get('item_id') === 'eq.' + itemId, 'Unscoped alias query');
          return json([{ sku: alias }]);
        }
        if (url.host === 'api.amazon.com') {
          assert((init?.body as URLSearchParams).get('refresh_token') === (scenario === 'amazon-1' ? 'one' : 'two'), 'Wrong seller credential');
          return json({ access_token: 'test-token' });
        }
        assert(url.host === 'sellingpartnerapi-fe.amazon.com' && (init?.method ?? 'GET') === 'GET', 'Unexpected request or Amazon write');
        searched++;
        if (url.searchParams.get('fulfillmentStatuses') === 'SHIPPED,PARTIALLY_SHIPPED') {
          assert(url.searchParams.get('includedData') === 'FULFILLMENT,PACKAGES', 'Personal data was requested');
          if (scenario === 'already-shipped' || scenario === 'already-two') {
            const orders = [shippedOrder];
            if (scenario === 'already-two') orders.push({ ...shippedOrder, orderId: '000-2345678-2345678' });
            return json({ orders });
          }
          return json({ orders: [] });
        }
        assert(url.searchParams.get('includedData') === 'FULFILLMENT,CANCELLATION', 'Personal data was requested');
        if (scenario === 'no-order' || scenario === 'already-shipped' || scenario === 'already-two') return json({ orders: [] });
        if (scenario === 'two-matches') {
          return url.searchParams.has('paginationToken')
            ? json({ orders: [{ ...amazonOrder, orderId: '000-2345678-2345678' }] })
            : json({ orders: [amazonOrder], pagination: { nextToken: 'another-page' } });
        }
        return json({ orders: [amazonOrder] });
      }) as typeof fetch;
      const result = await handler(new Request(project, {
        method: 'POST', body: JSON.stringify({ itemId, account: 'client-supplied-account' }),
        headers: scenario === 'anonymous' ? {} : { Authorization: 'Bearer session' },
      }));
      const expected: Record<string, number> = { anonymous: 401, 'other-worker': 403, shipped: 409, 'two-matches': 409, 'no-order': 404, 'already-two': 404 };
      assert(result.status === (expected[scenario] ?? 200), 'Wrong response: ' + result.status + ' ' + await result.clone().text());
      const lookups: Record<string, number> = { 'two-matches': 2, 'no-order': 2, 'already-shipped': 2, 'already-two': 2, anonymous: 0, 'other-worker': 0, shipped: 0 };
      assert(searched === (lookups[scenario] ?? 1), 'Unexpected lookup count ' + searched);
      const body = await result.text();
      assert(!body.includes('PRIVATE-') && !body.includes('test-token') && !body.includes('123456789012'), 'Information leaked');
      if (scenario === 'already-shipped') {
        const done = JSON.parse(body);
        assert(done.alreadyShipped === true && done.trackingLast4 === '9012' && done.carrier === 'ヤマト運輸' && done.late === true &&
          done.shipTime === '2025-11-15T22:00:00.000Z' && done.account === 'amazon-2', 'Wrong shipped answer ' + body);
      } else if (result.ok) {
        const order = JSON.parse(body);
        assert(order.account === scenario && order.orderId === amazonOrder.orderId && order.amazonSku === alias && order.shipBy, 'Wrong order');
      }
    } finally {
      globalThis.fetch = original;
      for (const [key, value] of previous) value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value);
    }
  });
}

Deno.test('normalizes tracking numbers and rejects anything else', async () => {
  const { normalizeTracking, carriers } = await import('./index.ts');
  assert(normalizeTracking('1234-5678-9012') === '123456789012', 'Hyphens kept');
  assert(normalizeTracking('１２３４５６７８９０１２') === '123456789012', 'Full-width digits rejected');
  assert(normalizeTracking('ABC123') === null && normalizeTracking('123') === null && normalizeTracking(12) === null, 'Bad value accepted');
  assert(carriers.yamato.code === 'YAMATO TRANSPORT' && carriers.japanpost.code === 'Japan Post' && carriers.sagawa.code === 'SAGAWA EXPRESS', 'Carrier codes changed');
});

for (const scenario of ['ok', 'rejected', 'unknown', 'stale-shipped', 'fresh-sending', 'stale-early', 'stale-late', 'bad-tracking', 'other-worker']) {
  Deno.test('self-shipping confirm ' + scenario, async () => {
    const env: Record<string, string> = {
      SUPABASE_URL: project, SUPABASE_ANON_KEY: 'anon-fixture', SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
      AMAZON_SELLER_ID: 'A1WI3OGPE43N2T', AMAZON_LWA_CLIENT_ID: 'one', AMAZON_LWA_CLIENT_SECRET: 'one', AMAZON_LWA_REFRESH_TOKEN: 'one',
      AMAZON_2_SELLER_ID: 'A3E7BXJWH9TP11', AMAZON_2_LWA_CLIENT_ID: 'two', AMAZON_2_LWA_CLIENT_SECRET: 'two', AMAZON_2_LWA_REFRESH_TOKEN: 'two',
    };
    const previous = Object.entries(env).map(([key, value]) => {
      const old = Deno.env.get(key);
      Deno.env.set(key, value);
      return [key, old] as const;
    });
    const original = globalThis.fetch;
    const calls: { kind: string; body?: unknown; url: string }[] = [];
    try {
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        const method = init?.method ?? 'GET';
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const json = (data: unknown, status = 200) => Response.json(data, { status });
        const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
        if (url.pathname === '/auth/v1/user') return json({ id: worker });
        if (url.pathname.endsWith('/current_staff_id')) return json(worker);
        if (url.pathname.endsWith('/staff')) return json([{ role: 'deliverer', is_active: true }]);
        if (url.pathname.endsWith('/items')) return json([{
          sku, asin, purchased_at: '2025-11-10', status: '取引中', is_accessory: false, sales_channel: '自己発送2',
          shipped_on: null, updated_at: '2025-11-12T01:00:00Z', deliverer_id: scenario === 'other-worker' ? itemId : worker,
        }]);
        if (url.pathname.endsWith('/item_sku_aliases')) return json([{ sku: alias }]);
        if (url.pathname.endsWith('/amazon_self_ship_confirmations')) {
          calls.push({ kind: 'db-' + method, body, url: String(url) });
          if (method === 'GET') {
            const age = { 'stale-shipped': 600_000, 'stale-early': 600_000, 'stale-late': 2_400_000 }[scenario] ?? 0;
            const created = new Date(Date.now() - age);
            return json(['stale-shipped', 'fresh-sending', 'stale-early', 'stale-late'].includes(scenario)
              ? [{ id: 'live-row', status: 'sending', order_id: amazonOrder.orderId, order_item_id: 'test-line', ship_date: created.toISOString(), created_at: created.toISOString() }] : []);
          }
          if (method === 'POST') return json(accept.includes('pgrst.object') ? { id: 'new-row' } : [{ id: 'new-row' }], 201);
          return new Response(null, { status: 204 });
        }
        if (url.pathname.endsWith('/rpc/apply_amazon_self_dispatch')) { calls.push({ kind: 'dispatch', body, url: String(url) }); return json(true); }
        if (url.host === 'api.amazon.com') return json({ access_token: 'test-token' });
        assert(url.host === 'sellingpartnerapi-fe.amazon.com', 'Unexpected host ' + url.host);
        if (url.pathname.endsWith('/shipmentConfirmation')) {
          calls.push({ kind: 'confirm', body, url: String(url) });
          if (scenario === 'rejected') return json({ errors: [{ code: 'InvalidInput', message: 'bad tracking' }] }, 400);
          if (scenario === 'unknown') return new Response('oops', { status: 500 });
          return new Response(null, { status: 204 });
        }
        assert(method === 'GET', 'Unexpected Amazon write');
        if (url.pathname.endsWith('/orders/' + amazonOrder.orderId)) {
          calls.push({ kind: 'status', url: String(url) });
          return json({ order: { orderId: amazonOrder.orderId, fulfillment: { fulfillmentStatus: scenario === 'stale-shipped' ? 'PARTIALLY_SHIPPED' : 'UNSHIPPED' },
            orderItems: [{ orderItemId: 'test-line', fulfillment: scenario === 'stale-shipped' ? { quantityFulfilled: 1, quantityUnfulfilled: 0 } : { quantityUnfulfilled: 1 } },
              { orderItemId: 'other-line', fulfillment: { quantityUnfulfilled: 1 } }] } });
        }
        calls.push({ kind: 'search', url: String(url) });
        return json({ orders: [amazonOrder] });
      }) as typeof fetch;
      const result = await handler(new Request(project, {
        method: 'POST', headers: { Authorization: 'Bearer session' },
        body: JSON.stringify({ itemId, action: 'confirm', carrier: 'yamato', trackingNumber: scenario === 'bad-tracking' ? 'abc' : '1234-5678-9012' }),
      }));
      const expected: Record<string, number> = { rejected: 400, unknown: 502, 'fresh-sending': 409, 'stale-early': 409, 'bad-tracking': 400, 'other-worker': 403 };
      const text = await result.text();
      assert(result.status === (expected[scenario] ?? 200), 'Wrong response: ' + result.status + ' ' + text);
      assert(!text.includes('test-token') && !text.includes('PRIVATE-'), 'Information leaked');
      const kinds = calls.map(call => call.kind);
      const confirms = calls.filter(call => call.kind === 'confirm');
      const patches = calls.filter(call => call.kind === 'db-PATCH');
      if (scenario === 'ok') {
        assert(confirms.length === 1, 'Amazon not called once');
        const sent = confirms[0].body as { marketplaceId: string; packageDetail: Record<string, unknown> };
        assert(sent.marketplaceId === 'A1VC38T7YXB528', 'Wrong marketplace');
        assert(sent.packageDetail.carrierCode === 'YAMATO TRANSPORT' && sent.packageDetail.trackingNumber === '123456789012', 'Wrong package');
        assert(JSON.stringify(sent.packageDetail.orderItems) === JSON.stringify([{ orderItemId: 'test-line', quantity: 1 }]), 'Wrong order items');
        assert(confirms[0].url.includes('/orders/v0/orders/' + amazonOrder.orderId + '/shipmentConfirmation'), 'Wrong order');
        assert(patches.length === 1 && (patches[0].body as { status: string }).status === 'confirmed', 'Not recorded as confirmed');
        const dispatch = calls.find(call => call.kind === 'dispatch')?.body as Record<string, unknown> | undefined;
        assert(dispatch?.p_updated_at === '2025-11-12T01:00:00Z' && dispatch?.p_status === '取引中', 'Snapshot not used for the lock');
        assert(JSON.parse(text).confirmed === true, 'Not confirmed');
      }
      if (scenario === 'rejected') {
        assert(patches.length === 1 && (patches[0].body as { status: string }).status === 'failed', 'Failure not recorded');
        assert(text.includes('bad tracking') && !kinds.includes('dispatch'), 'Wrong failure handling');
      }
      if (scenario === 'unknown') assert(confirms.length === 1 && patches.length === 0 && !kinds.includes('dispatch'), 'Unknown result must stay sending');
      if (scenario === 'stale-shipped') {
        assert(confirms.length === 0 && kinds.includes('status'), 'Re-sent instead of checking the order');
        assert(patches.length === 1 && (patches[0].body as { status: string }).status === 'confirmed' && kinds.includes('dispatch'), 'Not finalized');
      }
      if (scenario === 'stale-early') assert(kinds.includes('status') && confirms.length === 0 && patches.length === 0, 'Re-sent too early');
      if (scenario === 'stale-late') {
        assert(confirms.length === 1 && kinds.includes('db-POST'), 'Did not re-send after 30 minutes');
        assert((patches[0].body as { status: string }).status === 'failed' && (patches[1].body as { status: string }).status === 'confirmed', 'Wrong records');
      }
      if (['fresh-sending', 'bad-tracking', 'other-worker'].includes(scenario)) {
        assert(confirms.length === 0 && patches.length === 0 && !kinds.includes('db-POST'), 'Wrote when it must not');
      }
    } finally {
      globalThis.fetch = original;
      for (const [key, value] of previous) value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value);
    }
  });
}

Deno.test('judges the shipped state of the exact order item', async () => {
  const { itemShipState } = await import('./index.ts');
  const order = (status: string, mine: unknown) => ({ order: { fulfillment: { fulfillmentStatus: status },
    orderItems: [{ orderItemId: 'mine', fulfillment: mine }, { orderItemId: 'other', fulfillment: { quantityUnfulfilled: 1 } }] } });
  assert(itemShipState(order('SHIPPED', {}), 'mine') === 'shipped', 'Shipped order');
  assert(itemShipState(order('PARTIALLY_SHIPPED', { quantityFulfilled: 1, quantityUnfulfilled: 0 }), 'mine') === 'shipped', 'My line shipped in a partial order');
  assert(itemShipState(order('PARTIALLY_SHIPPED', { quantityUnfulfilled: 1 }), 'mine') === 'open', 'My line open in a partial order');
  assert(itemShipState(order('PARTIALLY_SHIPPED', {}), 'mine') === 'other', 'Unknown line state must not allow re-send');
  assert(itemShipState(order('UNSHIPPED', {}), 'mine') === 'other', 'Missing quantities must not allow re-send');
  assert(itemShipState(order('UNSHIPPED', { quantityUnfulfilled: 1 }), 'mine') === 'open', 'Unshipped order');
  assert(itemShipState(order('UNSHIPPED', { quantityUnfulfilled: 0 }), 'mine') === 'other', 'Zero open without shipped quantity is not shipped');
  const cancelled = { order: { fulfillment: { fulfillmentStatus: 'UNSHIPPED' }, orderItems: [{ orderItemId: 'mine',
    fulfillment: { quantityUnfulfilled: 1 }, cancellation: { cancellationExecution: { cancelledBy: 'BUYER' } } }] } };
  assert(itemShipState(cancelled, 'mine') === 'other', 'Cancelled line allowed re-send');
  const shippedButCancelled = { order: { ...cancelled.order, fulfillment: { fulfillmentStatus: 'SHIPPED' } } };
  assert(itemShipState(shippedButCancelled, 'mine') === 'other', 'Cancelled line treated as shipped');
  assert(itemShipState(order('SHIPPED', {}), 'missing') === 'other', 'Missing line treated as shipped');
  assert(itemShipState(order('CANCELLED', {}), 'mine') === 'other' && itemShipState(order('UNSHIPPED', {}), 'missing') === 'other', 'Cancelled or missing line');
});

Deno.test('recognizes an order whose shipment was already confirmed', () => {
  const match = (order: unknown) => matchShippedOrder(order, new Set([sku, alias]), asin, bought);
  const [line] = shippedOrder.orderItems;
  const done = match(shippedOrder)[0];
  assert(done?.trackingLast4 === '9012' && done.late === true && done.carrier === 'ヤマト運輸', 'Shipped order not recognized');
  assert(!JSON.stringify(done).includes('PRIVATE-'), 'Address leaked');
  assert(!match({ ...shippedOrder, salesChannel: { marketplaceId: 'other' } }).length, 'Wrong country matched');
  assert(!match({ ...shippedOrder, fulfillment: { ...shippedOrder.fulfillment, fulfillmentStatus: 'UNSHIPPED' } }).length, 'Unshipped matched');
  assert(!match({ ...shippedOrder, orderItems: [{ ...line, fulfillment: { quantityFulfilled: 0 } }] }).length, 'Unfulfilled line matched');
  assert(!match({ ...shippedOrder, orderItems: [{ ...line, product: { asin: 'B000000000', sellerSku: sku } }] }).length, 'Wrong ASIN matched');
  assert(!match({ ...shippedOrder, createdTime: '2025-11-01T00:00:00Z' }).length, 'Old order matched');
  assert(!match({ ...shippedOrder, packages: [shippedOrder.packages[0], shippedOrder.packages[0]] }).length, 'Two packages matched');
  const noPkg = match({ ...shippedOrder, packages: [] })[0];
  assert(noPkg && noPkg.carrier === null && noPkg.trackingLast4 === null && noPkg.late === false, 'Missing package not handled');
  const onTime = match({ ...shippedOrder, packages: [{ ...shippedOrder.packages[0], shipTime: '2025-11-13T01:00:00Z' }] })[0];
  assert(onTime?.late === false, 'On-time marked late');
});
