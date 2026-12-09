(function (root, factory) {
    'use strict';

    const pricing = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = pricing;
    } else {
        root.WholesalePricing = pricing;
    }
})(typeof window === 'object' ? window : globalThis, function () {
    'use strict';

    const MIN_MARGIN_PCT = 7;
    const MIN_ORDER_MULTIPLIER = 8;
    const MAX_QUANTITY = 1_000_000;
    const MAX_UNIT_SATANG = 10_000_000_000;
    const MAX_LINES = 100;
    const TIERS = Object.freeze([
        Object.freeze({ min_qty: 24, share_pct: 55 }),
        Object.freeze({ min_qty: 12, share_pct: 40 }),
        Object.freeze({ min_qty: 6, share_pct: 25 })
    ]);

    function moneyAmount(value) {
        if (typeof value === 'string') {
            const text = value.trim();
            if (!/^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) {
                return null;
            }
            value = Number(text.replace(/,/g, ''));
        }
        return Number.isFinite(value) && value >= 0 && value <= MAX_UNIT_SATANG / 100 ? value : null;
    }

    function decimalUnits(amount) {
        const [coefficient, exponent = '0'] = String(amount).split('e');
        const [whole, fraction = ''] = coefficient.split('.');
        const digits = BigInt(whole + fraction);
        const places = fraction.length - Number(exponent);
        return places < 0
            ? { digits: digits * 10n ** BigInt(-places), places: 0 }
            : { digits, places };
    }

    function roundRatio(numerator, denominator) {
        return (numerator + denominator / 2n) / denominator;
    }

    function ceilRatio(numerator, denominator) {
        return (numerator + denominator - 1n) / denominator;
    }

    function validQuantity(quantity) {
        return Number.isSafeInteger(quantity) && quantity > 0 && quantity <= MAX_QUANTITY;
    }

    function validUnitSatang(price) {
        return Number.isSafeInteger(price) && price > 0 && price <= MAX_UNIT_SATANG;
    }

    function priceForTier(retail, cost, sharePct) {
        const retailAmount = moneyAmount(retail);
        const costAmount = moneyAmount(cost);
        if (retailAmount === null || retailAmount <= 0 || costAmount === null ||
            !Number.isInteger(sharePct) || sharePct < 0 || sharePct > 100) {
            throw new RangeError('Invalid price, cost or tier percentage.');
        }

        const retailDecimal = decimalUnits(retailAmount);
        const costDecimal = decimalUnits(costAmount);
        const places = Math.max(retailDecimal.places, costDecimal.places);
        const scale = 10n ** BigInt(places);
        const retailScaled = retailDecimal.digits * 10n ** BigInt(places - retailDecimal.places);
        const costScaled = costDecimal.digits * 10n ** BigInt(places - costDecimal.places);
        const share = BigInt(sharePct);
        const retainedPct = BigInt(100 - MIN_MARGIN_PCT);

        // These ratios express satang exactly, even when the inventory cost has fractional satang.
        const tierNumerator = retailScaled * (100n - share) + costScaled * share;
        const floorNumerator = costScaled * 10_000n;
        const retailUnitSatang = Number(roundRatio(retailScaled * 100n, scale));
        const tierUnitSatang = Number(roundRatio(tierNumerator, scale));
        const floorUnitSatang = Number(ceilRatio(floorNumerator, scale * retainedPct));
        const wholesaleUnitSatang = Math.min(retailUnitSatang, Math.max(tierUnitSatang, floorUnitSatang));
        const wsPrice = wholesaleUnitSatang / 100;
        const saleScaled = BigInt(wholesaleUnitSatang) * scale;
        const profitScaled = saleScaled - costScaled * 100n;
        const marginPct = saleScaled === 0n ? 0 : Number(profitScaled * 1_000_000n / saleScaled) / 10_000;

        return {
            wsPrice,
            discount: (retailUnitSatang - wholesaleUnitSatang) / 100,
            marginPct,
            capped: floorNumerator > tierNumerator * retainedPct,
            retailBelowFloor: costScaled * 100n > retailScaled * retainedPct,
            wholesaleUnitSatang,
            retailUnitSatang
        };
    }

    function calcPrice(product, quantity) {
        const rawStock = String(product?.stock ?? '').replace(/,/g, '').trim();
        const stock = rawStock && Number.isFinite(Number(rawStock)) ? Number(rawStock) : null;
        const retail = moneyAmount(product?.retail_price);
        if (retail === null) return { status: 'no_retail', stock };
        const cost = moneyAmount(product?.cost);
        if (cost === null) return { status: 'no_cost', stock, retail };
        if (retail <= cost) return { status: 'no_profit', stock, retail, cost };
        if (!validQuantity(quantity)) return { status: 'invalid_quantity', stock, retail, cost };

        const tier = TIERS.find(entry => quantity >= entry.min_qty);
        if (!tier) return { status: 'below_min', stock, retail, cost, minQty: TIERS[TIERS.length - 1].min_qty };

        const price = priceForTier(retail, cost, tier.share_pct);
        if (!validUnitSatang(price.wholesaleUnitSatang) || !validUnitSatang(price.retailUnitSatang)) {
            return { status: 'no_retail', stock };
        }

        const totalSatang = price.wholesaleUnitSatang * quantity;
        if (!Number.isSafeInteger(totalSatang) || !Number.isSafeInteger(price.retailUnitSatang * quantity)) {
            return { status: 'invalid_quantity', stock, retail, cost };
        }

        const costDecimal = decimalUnits(cost);
        const minOrderSatang = Number(ceilRatio(
            costDecimal.digits * BigInt(MIN_ORDER_MULTIPLIER * 100),
            10n ** BigInt(costDecimal.places)
        ));
        const profitPerUnit = price.wsPrice - cost;
        return {
            status: totalSatang >= minOrderSatang ? 'success' : 'min_order_not_met',
            stock, retail, cost, tier,
            total: totalSatang / 100,
            minOrder: minOrderSatang / 100,
            ...price,
            profitPerUnit,
            totalProfit: profitPerUnit * quantity
        };
    }

    function itemText(value, maxLength) {
        const text = value ?? '';
        if (typeof text !== 'string' || text.trim().length > maxLength) {
            throw new RangeError('Invalid product name, SKU or barcode.');
        }
        return text.trim();
    }

    function createLine(product, quantity) {
        const price = calcPrice(product, quantity);
        if (price.status !== 'success' && price.status !== 'min_order_not_met') {
            throw new RangeError('This product and quantity cannot be quoted.');
        }
        const sku = itemText(product.sku, 160);
        const barcode = itemText(product.barcode, 160);
        const name = itemText(product.name, 500) || sku || barcode;
        if (!name) throw new RangeError('The quote item must identify a product.');
        return {
            sku, name, barcode, quantity,
            retailUnitSatang: price.retailUnitSatang,
            wholesaleUnitSatang: price.wholesaleUnitSatang
        };
    }

    function totals(items) {
        if (!Array.isArray(items) || items.length > MAX_LINES) {
            throw new RangeError('A quote can contain at most 100 lines.');
        }

        let retailTotalSatang = 0;
        let totalSatang = 0;
        for (const item of items) {
            if (!validQuantity(item?.quantity) || !validUnitSatang(item.retailUnitSatang) ||
                !validUnitSatang(item.wholesaleUnitSatang) || item.wholesaleUnitSatang > item.retailUnitSatang) {
                throw new RangeError('Invalid quote line quantity or unit price.');
            }
            retailTotalSatang += item.quantity * item.retailUnitSatang;
            totalSatang += item.quantity * item.wholesaleUnitSatang;
            if (!Number.isSafeInteger(retailTotalSatang) || !Number.isSafeInteger(totalSatang)) {
                throw new RangeError('Quote totals are too large.');
            }
        }
        return { retailTotalSatang, totalSatang, discountSatang: retailTotalSatang - totalSatang };
    }

    return Object.freeze({ TIERS, MIN_MARGIN_PCT, priceForTier, calcPrice, createLine, totals });
});
