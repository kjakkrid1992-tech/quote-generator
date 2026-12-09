(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory(require('./wholesale-pricing.js'));
    } else {
        root.WholesaleHistory = factory(root.WholesalePricing);
    }
})(typeof globalThis === 'undefined' ? this : globalThis, function (pricing) {
    'use strict';

    const FIREBASE_KEY = /^[A-Za-z0-9_-]{1,128}$/;
    const OFFER_ID = /^[A-Za-z0-9_-]{20}$/;
    const MAX_CUSTOMER_LENGTH = 160;

    function readItem({ sku, name, barcode, quantity, retailUnitSatang, wholesaleUnitSatang }) {
        if (typeof name !== 'string' || !name.trim() || name.length > 500 ||
            typeof sku !== 'string' || sku.length > 160 || typeof barcode !== 'string' || barcode.length > 160) {
            throw new Error('ข้อมูลสินค้าในรายการราคายังไม่ครบ');
        }
        return { sku, name, barcode, quantity, retailUnitSatang, wholesaleUnitSatang };
    }

    function offerContent({ customer = '', items }) {
        if (typeof customer !== 'string' || customer.length > MAX_CUSTOMER_LENGTH) {
            throw new Error('ชื่อลูกค้ายาวเกินกำหนด');
        }
        if (!Array.isArray(items) || items.length === 0) throw new Error('ยังไม่มีรายการสินค้าให้บันทึก');
        pricing.totals(items);
        return {
            customer: customer.trim(),
            items: items.map(readItem)
        };
    }

    function readOffer(id, value) {
        if (!value || !Number.isSafeInteger(value.createdAt) || value.createdAt < 0) return null;
        try {
            return { id, createdAt: value.createdAt, ...offerContent(value) };
        } catch {
            return null;
        }
    }

    function connect(database, uid) {
        if (typeof uid !== 'string' || !FIREBASE_KEY.test(uid)) throw new Error('ไม่พบบัญชีสำหรับบันทึกราคา');
        const offers = database.ref('wholesaleOffers').child(uid);

        async function list() {
            const snapshot = await offers.orderByChild('createdAt').once('value');
            const history = [];
            snapshot.forEach(entry => {
                const offer = readOffer(entry.key, entry.val());
                if (offer) history.push(offer);
            });
            return history.reverse();
        }

        function newId() {
            return offers.push().key;
        }

        async function save(id, candidate) {
            if (typeof id !== 'string' || !OFFER_ID.test(id)) throw new Error('ไม่พบเลขอ้างอิงราคาที่บันทึก');
            const content = offerContent(candidate);
            const offer = offers.child(id);
            try {
                await offer.set({ ...content, createdAt: { '.sv': 'timestamp' } });
            } catch (writeError) {
                // A retry can follow a successful write whose response was interrupted.
                const existing = await offer.once('value').catch(() => null);
                const saved = existing && readOffer(id, existing.val());
                if (saved && JSON.stringify(offerContent(saved)) === JSON.stringify(content)) return saved;
                throw writeError;
            }
            const saved = readOffer(id, (await offer.once('value')).val());
            if (!saved) throw new Error('ยังอ่านราคาที่บันทึกกลับมาไม่ได้ กรุณาลองอีกครั้ง');
            return saved;
        }

        return { list, newId, save };
    }

    return { connect };
});
