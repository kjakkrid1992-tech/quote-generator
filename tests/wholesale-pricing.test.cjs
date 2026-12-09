'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { TIERS, priceForTier, calcPrice, createLine, totals } = require('../wholesale-pricing.js');

const product = {
    sku: '008789',
    name: 'Product A',
    barcode: '0000123',
    retail_price: '100.99',
    cost: '82',
    stock: '1,250'
};

test('uses the existing wholesale tier thresholds and order minimum', () => {
    assert.deepEqual(TIERS.map(({ min_qty, share_pct }) => [min_qty, share_pct]), [
        [24, 55], [12, 40], [6, 25]
    ]);
    assert.equal(calcPrice(product, 5).status, 'below_min');
    assert.equal(calcPrice(product, 5).minQty, 6);
    assert.equal(calcPrice(product, 6).status, 'min_order_not_met');
    assert.equal(calcPrice(product, 6).minOrder, 656);
    assert.equal(calcPrice(product, 11).tier.share_pct, 25);
    assert.equal(calcPrice(product, 12).tier.share_pct, 40);
    assert.equal(calcPrice(product, 24).tier.share_pct, 55);
    assert.equal(calcPrice(product, 12).stock, 1250);
    assert.equal(createLine(product, 6).quantity, 6);
});

test('the displayed rounded wholesale unit reconciles with every quote total', () => {
    const result = calcPrice(product, 12);
    assert.equal(result.wsPrice, 93.39);
    assert.equal(result.total, 1120.68);
    assert.equal(result.wholesaleUnitSatang, 9339);
    assert.equal(result.retailUnitSatang, 10099);

    const line = createLine(product, 12);
    assert.deepEqual(line, {
        sku: '008789', name: 'Product A', barcode: '0000123', quantity: 12,
        retailUnitSatang: 10099, wholesaleUnitSatang: 9339
    });
    assert.deepEqual(totals([line]), {
        retailTotalSatang: 121188, totalSatang: 112068, discountSatang: 9120
    });

    const second = createLine({ name: 'Product B', retail_price: '24.49', cost: '12.01' }, 24);
    assert.deepEqual(totals([line, second]), {
        retailTotalSatang: 179964, totalSatang: 154380, discountSatang: 25584
    });
    assert.equal(second.sku, '');
    assert.equal(second.barcode, '');
});

test('rounds exact half satang upward and keeps the 7% margin floor when possible', () => {
    assert.equal(priceForTier(1.03, 0.93, 25).wholesaleUnitSatang, 101);
    const floor = priceForTier(100, 92.5, 55);
    assert.equal(floor.capped, true);
    assert.equal(floor.wholesaleUnitSatang, 9947);
    assert.ok(floor.marginPct > 7);

    const exactFloor = priceForTier(10.08, 9.3, 55);
    assert.equal(exactFloor.wsPrice, 10);
    assert.equal(exactFloor.marginPct, 7);

    const retailCap = priceForTier(100, 95, 55);
    assert.equal(retailCap.wsPrice, 100);
    assert.equal(retailCap.retailBelowFloor, true);
    assert.equal(retailCap.discount, 0);
});

test('keeps fractional inventory cost precision when enforcing the order minimum', () => {
    const small = { name: 'Small product', retail_price: '1.17', cost: '0.8352' };
    const price = calcPrice(small, 6);
    assert.equal(price.minOrder, 6.69);
    assert.equal(price.status, 'min_order_not_met');
    assert.equal(price.total, 6.54);
});

test('rejects incomplete price data and unsafe quote lines', () => {
    assert.equal(calcPrice({ ...product, retail_price: '' }, 12).status, 'no_retail');
    assert.equal(calcPrice({ ...product, cost: '50 THB' }, 12).status, 'no_cost');
    assert.equal(calcPrice({ ...product, cost: 101 }, 12).status, 'no_profit');
    assert.equal(calcPrice({ ...product, retail_price: '1,200.00' }, 12).retailUnitSatang, 120000);

    for (const quantity of [0, -1, 6.1, '12', 1_000_001]) {
        assert.equal(calcPrice(product, quantity).status, 'invalid_quantity');
        assert.throws(() => createLine(product, quantity), RangeError);
    }
    assert.throws(() => createLine({ ...product, name: 'x'.repeat(501) }, 12), RangeError);
    assert.throws(() => createLine({ ...product, sku: '', name: '', barcode: '' }, 12), RangeError);
});

test('rejects unsupported or overflowing totals while allowing an empty draft', () => {
    assert.deepEqual(totals([]), { retailTotalSatang: 0, totalSatang: 0, discountSatang: 0 });
    assert.throws(() => totals([{
        quantity: 1, retailUnitSatang: 20, wholesaleUnitSatang: 21
    }]), RangeError);
    assert.throws(() => totals(Array(101).fill(createLine(product, 12))), RangeError);
    const large = { quantity: 500_000, retailUnitSatang: 10_000_000_000, wholesaleUnitSatang: 1 };
    assert.throws(() => totals([large, large]), RangeError);
});
