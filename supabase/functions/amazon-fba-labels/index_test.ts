import {handler} from './index.ts';

function assert(value: unknown, message: string) { if (!value) throw new Error(message); }

const project = 'https://test.supabase.co';
const worker = 'a4ee019c-ae57-46ce-a59e-4c9372406516';
const itemId = 'a67b319e-73b7-4816-9e10-89bf191fca46';
const sku = '1250c-AABB-20261101-400';
const oldSku = '1250c-AABB-20261101-350';
const asin = 'B0006NL5SM';
const image = 'https://m.media-amazon.com/images/P/B0006NL5SM.01.LZZZZZZZ.jpg';
const market = 'A1VC38T7YXB528';

for (const scenario of [
  'anonymous', 'other-worker', 'changed-channel', 'wrong-sku', 'unknown-fnsku', 'catalog-missing', 'with-photo',
  'without-photo', 'historical-sku', 'plan-sku', 'plan-sku-missing-in-amazon', 'alias-without-plan', 'plan-without-alias',
  'listing-fnsku', 'listing-other-asin', 'listing-error', 'listing-other-sku', 'listing-other-market', 'listing-two-codes', 'listing-bad-code', 'listing-down', 'listing-forbidden', 'listing-broken', 'inventory-two-codes',
]) {
  Deno.test('FBA labels: ' + scenario, async () => {
    const originalFetch = globalThis.fetch;
    const values: Record<string, string> = {
      SUPABASE_URL: project, SUPABASE_ANON_KEY: 'test-key', SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
      AMAZON_2_LWA_CLIENT_ID: 'test-client', AMAZON_2_LWA_CLIENT_SECRET: 'test-secret',
      AMAZON_2_LWA_REFRESH_TOKEN: 'test-refresh', AMAZON_2_SELLER_ID: 'test-seller',
    };
    const previous = Object.keys(values).map(key => [key, Deno.env.get(key)] as const);
    const calls: string[] = [];
    const requestOldSku = ['plan-sku', 'plan-sku-missing-in-amazon', 'alias-without-plan', 'plan-without-alias'].includes(scenario);
    try {
      for (const [key, value] of Object.entries(values)) Deno.env.set(key, value);
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push(url.href);
        const json = (value: unknown, status = 200) => Promise.resolve(Response.json(value, {status}));
        if (url.pathname === '/auth/v1/user') return json({id: 'fake-user'});
        if (url.pathname.endsWith('/rpc/current_staff_id')) return json(worker);
        if (url.pathname.endsWith('/rpc/is_admin')) return json(false);
        if (url.pathname.endsWith('/v_items')) return json([{
          sku, asin, title: 'beyerdynamic ヘッドホン', model_no: 'DT 770 PRO', condition: '非常に良い', sales_channel: 'FBA2', status: '商品登録前',
          is_accessory: true, deliverer_id: scenario === 'other-worker' ? 'different-worker' : worker,
        }]);
        if (url.pathname.endsWith('/staff')) return json([{is_active: true}]);
        if (url.pathname.endsWith('/item_sku_aliases')) {
          assert(url.searchParams.get('item_id') === 'eq.' + itemId, 'Alias lookup must be scoped to this item');
          if (requestOldSku) {
            assert(url.searchParams.get('sku') === 'eq.' + oldSku, 'Exact stored alias required');
            return json(scenario === 'plan-without-alias' ? [] : [{sku: oldSku}]);
          }
          return json(scenario === 'historical-sku' ? [{sku: oldSku}] : []);
        }
        if (url.pathname.endsWith('/fba_inbound_items')) {
          const filters = {
            item_id: 'eq.' + itemId, sku: 'eq.' + oldSku, asin: 'eq.' + asin, condition: 'eq.非常に良い',
            sales_channel: 'eq.FBA2', released_at: 'is.null', published_at: 'is.null',
            'fba_inbound_plans.account': 'eq.FBA2', 'fba_inbound_plans.staff_id': 'eq.' + worker,
            'fba_inbound_plans.stage': 'neq.cancelled',
          };
          assert(new Headers(init?.headers).get('apikey') === 'test-service-key', 'Plan lookup requires server access');
          for (const [key, value] of Object.entries(filters)) assert(url.searchParams.get(key) === value, 'Missing plan guard: ' + key);
          return json(scenario === 'alias-without-plan' ? [] : [{sku: oldSku, fba_inbound_plans: {id: itemId}}]);
        }
        if (url.pathname === '/auth/o2/token') {
          assert((init?.body as URLSearchParams).get('refresh_token') === 'test-refresh', 'Wrong Amazon account');
          return json({access_token: 'test-access'});
        }
        assert(url.hostname === 'sellingpartnerapi-fe.amazon.com' && (init?.method ?? 'GET') === 'GET', 'Unexpected Amazon write or host');
        assert(url.searchParams.get('marketplaceIds') === market, 'Wrong marketplace');
        if (url.pathname === '/fba/inventory/v1/summaries') {
          const requestedSku = url.searchParams.get('sellerSkus');
          assert(requestOldSku ? requestedSku === oldSku : requestedSku === sku || (scenario === 'historical-sku' && requestedSku === oldSku),
            'Unmodified seller SKU required for Amazon');
          if (scenario === 'inventory-two-codes') return json({payload: {inventorySummaries: [
            {sellerSku: requestedSku, asin, fnSku: 'X001234567'}, {sellerSku: requestedSku, asin, fnSku: 'X009999999'}]}});
          if (scenario === 'plan-sku-missing-in-amazon' || scenario.startsWith('listing-')) return json({payload: {inventorySummaries: []}});
          if (scenario === 'historical-sku' && requestedSku === sku) return json({payload: {inventorySummaries: []}});
          return json({payload: {inventorySummaries: [{
            sellerSku: scenario === 'wrong-sku' ? 'other-sku' : requestedSku,
            asin, fnSku: scenario === 'unknown-fnsku' ? asin : 'X001234567', productName: 'DT 770 PRO',
          }]}});
        }
        if (url.pathname === '/listings/2021-08-01/items/test-seller/' + encodeURIComponent(requestOldSku ? oldSku : sku)) {
          assert(url.searchParams.get('includedData') === 'summaries', 'Listing summaries required');
          if (scenario === 'listing-error') return json({errors: [{code: 'NOT_FOUND'}]}, 404);
          if (scenario === 'listing-broken') return Promise.resolve(new Response('<html>', {status: 200}));
          if (scenario === 'listing-down') return json({errors: [{code: 'InternalFailure'}]}, 500);
          if (scenario === 'listing-forbidden') return json({errors: [{code: 'Unauthorized'}]}, 403);
          const row = {marketplaceId: scenario === 'listing-other-market' ? 'A1PA6795UKMFR9' : market,
            asin: scenario === 'listing-other-asin' ? 'B000000000' : asin,
            fnSku: scenario === 'listing-bad-code' ? asin : scenario.startsWith('listing-') ? 'X001234567' : undefined, itemName: 'DT 770 PRO'};
          return json({sku: scenario === 'listing-other-sku' ? 'other-sku' : requestOldSku ? oldSku : sku,
            summaries: scenario === 'listing-two-codes' ? [row, {...row, fnSku: 'X009999999'}] : [row]});
        }
        if (url.pathname === '/catalog/2022-04-01/items/' + asin) {
          if (scenario === 'catalog-missing') return json({error: 'unavailable'}, 403);
          return json({asin, images: [{marketplaceId: market, images: [{variant: 'PT01', link: image}, {variant: 'MAIN', link: image}]}]});
        }
        throw new Error('Unexpected endpoint: ' + url.pathname);
      }) as typeof fetch;
      const response = await handler(new Request(project, {method: 'POST',
        headers: scenario === 'anonymous' ? {} : {Authorization: 'Bearer test-session'},
        body: JSON.stringify({itemId, expectedSku: requestOldSku ? oldSku : sku, expectedChannel: scenario === 'changed-channel' ? 'FBA1' : 'FBA2', includePhoto: scenario !== 'without-photo'}),
      }));
      const expected: Record<string, number> = {anonymous: 401, 'other-worker': 403, 'changed-channel': 409, 'wrong-sku': 409,
        'unknown-fnsku': 409, 'plan-sku-missing-in-amazon': 409, 'listing-other-asin': 409, 'listing-error': 409, 'listing-other-sku': 409, 'listing-other-market': 409, 'listing-two-codes': 409, 'listing-bad-code': 409, 'listing-down': 502, 'listing-broken': 502, 'listing-forbidden': 502, 'inventory-two-codes': 409, 'alias-without-plan': 409, 'plan-without-alias': 409};
      assert(response.status === (expected[scenario] ?? 200), 'Incorrect status: ' + response.status);
      const body = await response.json();
      if (response.ok) {
        assert(body.fnsku === 'X001234567' && body.condition === '非常に良い', 'Incorrect label');
        assert(body.modelNo === 'DT 770 PRO', 'Inventory model number missing');
        assert(body.image === (['with-photo','historical-sku','plan-sku','listing-fnsku'].includes(scenario) ? image : null), 'Incorrect image');
      }
      if (['anonymous','other-worker','changed-channel','alias-without-plan','plan-without-alias'].includes(scenario)) {
        assert(!calls.some(url => url.includes('amazon.com')), 'Amazon contacted before access checks');
      }
      if (['wrong-sku','plan-sku-missing-in-amazon'].includes(scenario) || (scenario.startsWith('listing-') && !['listing-fnsku','listing-down','listing-forbidden','listing-broken'].includes(scenario))) {
        assert(body.error.includes('時間をおいて'), 'Unclear waiting message');
      }
      // 在庫一覧に同じSKU・ASINの行があるのにFNSKUが合わないときは、出品情報で上書きしない。
      if (['unknown-fnsku','inventory-two-codes'].includes(scenario)) assert(!calls.some(url => url.includes('/listings/')), 'Inventory conflict must not fall back');
      if (['with-photo','plan-sku','historical-sku'].includes(scenario)) assert(!calls.some(url => url.includes('/listings/')), 'Unneeded listing lookup');
      if (['listing-down','listing-broken'].includes(scenario)) assert(body.error.includes('再試行'), 'Outage must not look like waiting');
      if (scenario === 'listing-forbidden') assert(body.error.includes('権限'), 'Permission problem must be named');
      if (scenario === 'without-photo') assert(!calls.some(url => url.includes('/catalog/')), 'Unrequested photo lookup');
      assert(!JSON.stringify(body).includes('test-access'), 'Amazon credential leaked');
    } finally {
      globalThis.fetch = originalFetch;
      for (const [key, value] of previous) value === undefined ? Deno.env.delete(key) : Deno.env.set(key, value);
    }
  });
}
