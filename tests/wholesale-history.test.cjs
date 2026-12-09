const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../wholesale-history.js');

const originalOffer = {
    customer: '  ร้านตัวอย่าง  ',
    items: [{
        sku: 'TEST-01',
        barcode: '00123',
        name: 'สินค้าทดสอบ',
        quantity: 12,
        retailUnitSatang: 10099,
        wholesaleUnitSatang: 9339
    }]
};

function makeDatabase() {
    const records = new Map();
    let interrupted = false;
    let sequence = 0;
    function reference(path) {
        return {
            child: key => reference(path + '/' + key),
            push: () => ({ key: '-' + String(++sequence).padStart(19, '0') }),
            orderByChild: key => {
                assert.equal(key, 'createdAt');
                return reference(path);
            },
            async set(value) {
                if (records.has(path)) throw new Error('Existing offer is immutable');
                assert.deepEqual(value.createdAt, { '.sv': 'timestamp' });
                records.set(path, { ...value, createdAt: 1000 + sequence });
                if (interrupted) {
                    interrupted = false;
                    throw new Error('Write confirmation was interrupted');
                }
            },
            async once(event) {
                assert.equal(event, 'value');
                return {
                    val: () => records.get(path) ?? null,
                    forEach(callback) {
                        const children = [...records].filter(([key]) => key.startsWith(path + '/'));
                        children.sort(([, a], [, b]) => a.createdAt - b.createdAt);
                        for (const [key, data] of children) callback({ key: key.split('/').at(-1), val: () => data });
                    }
                };
            }
        };
    }
    return { ref: reference, interrupt: () => { interrupted = true; } };
}

test('offer history preserves exact unit amounts and orders each account independently', async () => {
    const db = makeDatabase();
    const shop = connect(db, 'shop');
    const testAccount = connect(db, 'test-user');
    const saved = await shop.save(shop.newId(), originalOffer);
    const next = await shop.save(shop.newId(), {
        customer: '', items: [{ ...originalOffer.items[0], wholesaleUnitSatang: 9465 }]
    });
    assert.equal(saved.customer, 'ร้านตัวอย่าง');
    assert.equal(saved.items[0].barcode, '00123');
    assert.equal(saved.items[0].wholesaleUnitSatang, 9339);
    assert.deepEqual((await shop.list()).map(offer => offer.id), [next.id, saved.id]);
    assert.deepEqual(await testAccount.list(), []);
});

test('same reference can be retried after a committed write but cannot overwrite a price', async () => {
    const db = makeDatabase();
    const history = connect(db, 'shop');
    const id = history.newId();
    db.interrupt();
    const saved = await history.save(id, originalOffer);
    assert.equal(saved.createdAt, 1001);
    assert.deepEqual(await history.save(id, originalOffer), saved);
    await assert.rejects(history.save(id, { ...originalOffer, customer: 'ลูกค้าอีกคน' }),
        /immutable/);
    assert.equal((await history.list()).length, 1);
});

test('empty offers and invalid history paths are rejected', async () => {
    const db = makeDatabase();
    assert.throws(() => connect(db, 'bad/path'));
    const history = connect(db, 'shop');
    await assert.rejects(history.save(history.newId(), { items: [] }));
    assert.deepEqual(await history.list(), []);
});
