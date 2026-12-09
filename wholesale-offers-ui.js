(function (global) {
    'use strict';

    const MAX_QUANTITY = 1_000_000;
    const MAX_ITEMS = 100;
    const moneyFormat = new Intl.NumberFormat('th-TH');
    const dateFormat = new Intl.DateTimeFormat('th-TH', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Bangkok'
    });
    const money = satang => moneyFormat.format(Math.floor(satang / 100)) + '.' + String(satang % 100).padStart(2, '0');
    const quantityText = quantity => quantity.toLocaleString('th-TH');
    const sameItem = (a, b) => a.sku && b.sku ? a.sku === b.sku
        : a.barcode && b.barcode ? a.barcode === b.barcode : a.name === b.name;
    const isDenied = error => /permission[_ -]denied/i.test([error?.code, error?.message].join(' '));

    function makeElement(tag, className, content) {
        const element = document.createElement(tag);
        element.className = className;
        if (content !== undefined) element.textContent = content;
        return element;
    }

    function formattedOffer(items) {
        const { totalSatang, discountSatang } = global.WholesalePricing.totals(items);
        const lines = items.map(item => {
            const unitDiscount = item.retailUnitSatang - item.wholesaleUnitSatang;
            return [
                item.name || item.sku || item.barcode,
                'จำนวน ' + quantityText(item.quantity) + ' ชิ้น',
                'ราคาหลังลด ' + money(item.wholesaleUnitSatang) + ' บาท/ชิ้น',
                'ส่วนลด ' + money(unitDiscount) + ' บาท/ชิ้น • รวม ' + money(unitDiscount * item.quantity) + ' บาท',
                'ยอดรวม ' + money(item.wholesaleUnitSatang * item.quantity) + ' บาท'
            ].join('\n');
        });
        if (items.length > 1) {
            lines.push('ส่วนลดรวมทั้งรายการ ' + money(discountSatang) + ' บาท\nยอดชำระรวม ' + money(totalSatang) + ' บาท');
        }
        return lines.join('\n\n');
    }

    function readBaht(value) {
        const amount = value.trim();
        if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount)) return null;
        const [baht, fraction = ''] = amount.replace(/,/g, '').split('.');
        const satang = Number(baht) * 100 + Number(fraction.padEnd(2, '0'));
        return Number.isSafeInteger(satang) ? satang : null;
    }

    function create({ database, clearSelectedProduct }) {
        const ids = [
            'offerStorageError', 'offerNav', 'offerQuoteTab', 'offerHistoryTab', 'offerBuild',
            'offerDraft', 'offerDraftItems', 'offerDraftTotal', 'offerDraftPending', 'offerAddBtn', 'offerSaveBtn',
            'offerCustomer', 'offerDraftStatus', 'offerHistory', 'offerHistorySearch', 'offerHistoryQty',
            'offerHistoryStatus', 'offerHistoryList', 'offerHistoryRetry', 'offerDetail',
            'offerDetailMeta', 'offerDetailText', 'offerDetailCopy', 'offerDetailStatus', 'offerPosBtn',
            'offerPos', 'offerPosItems', 'offerPosBase', 'offerPosTotal', 'offerPosDiscount',
            'offerPosForm', 'offerPosSubtotal', 'offerPosStatus', 'offerPrevious',
            'offerPreviousPrice', 'offerPreviousMeta', 'offerPreviousBtn'
        ];
        const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
        let history = null;
        let candidate = null;
        let draft = [];
        let saved = [];
        let historyLoad = 0;
        let historyLoading = false;
        let historyLoaded = false;
        let priorSelection = null;
        let previousOffer = null;
        let pendingSave = null;
        let saving = false;
        let activeOffer = null;

        function setTab(showHistory) {
            ui.offerQuoteTab.setAttribute('aria-pressed', String(!showHistory));
            ui.offerHistoryTab.setAttribute('aria-pressed', String(showHistory));
            ui.offerBuild.classList.toggle('hidden', showHistory);
            ui.offerHistory.classList.toggle('hidden', !showHistory);
        }

        function storageMessage(message = '') {
            ui.offerStorageError.textContent = message;
            ui.offerStorageError.classList.toggle('hidden', !message);
        }

        function resetDetails() {
            activeOffer = null;
            ui.offerDetailMeta.textContent = '';
            ui.offerDetailText.value = '';
            ui.offerDetailStatus.textContent = '';
            ui.offerPosItems.replaceChildren();
            ui.offerPosBase.textContent = '';
            ui.offerPosTotal.textContent = '';
            ui.offerPosDiscount.textContent = '';
            ui.offerPosSubtotal.value = '';
            ui.offerPosStatus.textContent = '';
            ui.offerPos.classList.add('hidden');
            ui.offerPosBtn.setAttribute('aria-expanded', 'false');
        }

        function setUser(uid) {
            history = uid ? global.WholesaleHistory.connect(database, uid) : null;
            candidate = null;
            draft = [];
            saved = [];
            historyLoad++;
            historyLoading = false;
            historyLoaded = false;
            priorSelection = null;
            pendingSave = null;
            saving = false;
            if (ui.offerDetail.open) ui.offerDetail.close();
            resetDetails();
            ui.offerCustomer.value = '';
            ui.offerHistorySearch.value = '';
            ui.offerHistoryQty.value = '';
            ui.offerDraftStatus.textContent = '';
            ui.offerHistoryStatus.textContent = '';
            ui.offerHistoryList.replaceChildren();
            ui.offerHistoryRetry.classList.add('hidden');
            ui.offerNav.classList.toggle('hidden', !history);
            storageMessage();
            setTab(false);
            renderDraft();
            renderPreviousOffer();
        }

        function clearOnDenied(error) {
            if (!isDenied(error)) return false;
            setUser(null);
            storageMessage('บัญชีนี้ไม่มีสิทธิ์อ่านหรือบันทึกประวัติราคาส่ง');
            return true;
        }

        function renderDraft() {
            const hasDraft = draft.length > 0;
            const existing = candidate && draft.find(({ item }) => sameItem(item, candidate.item));
            const pendingChange = existing && ['quantity', 'wholesaleUnitSatang', 'retailUnitSatang']
                .some(field => existing.item[field] !== candidate.item[field]);
            ui.offerAddBtn.classList.toggle('hidden', !history || !candidate);
            ui.offerAddBtn.disabled = saving;
            ui.offerAddBtn.textContent = 'เพิ่มเพื่อเสนอหลายสินค้า';
            if (hasDraft && candidate) {
                ui.offerAddBtn.textContent = existing ? 'อัปเดตรายการนี้' : 'เพิ่มสินค้าในรายการ';
            }
            ui.offerDraft.classList.toggle('hidden', !history || (!candidate && !hasDraft));
            ui.offerCustomer.disabled = saving;
            ui.offerSaveBtn.disabled = saving;
            ui.offerSaveBtn.textContent = saving ? 'กำลังบันทึก...' : 'บันทึกและคัดลอกคำตอบ';
            if (!saving && hasDraft) {
                ui.offerSaveBtn.textContent = 'บันทึกและคัดลอก ' + quantityText(draft.length) + ' รายการ';
            }
            ui.offerDraftPending.textContent = '';
            if (hasDraft && candidate && !existing) {
                ui.offerDraftPending.textContent = 'สินค้าที่กำลังดูจะรวมในคำตอบเมื่อกดเพิ่มสินค้าในรายการ';
            } else if (pendingChange) {
                ui.offerDraftPending.textContent = 'ราคาหรือจำนวนที่กำลังดูจะใช้เมื่อกดอัปเดตรายการนี้';
            }
            ui.offerDraftItems.replaceChildren(...draft.map(({ item, belowMinimum }, index) => {
                const row = makeElement('li', 'flex flex-wrap items-start justify-between gap-2 py-2 text-sm');
                const detail = makeElement('div', 'min-w-0 flex-1');
                detail.append(
                    makeElement('p', 'break-words font-semibold text-slate-800', item.name || item.sku || item.barcode),
                    makeElement('p', 'text-slate-600', quantityText(item.quantity) + ' ชิ้น × ' + money(item.wholesaleUnitSatang) + ' บาท')
                );
                if (belowMinimum) {
                    detail.append(makeElement('p', 'text-amber-800', 'ยอดรายการนี้ต่ำกว่าเกณฑ์ราคาส่ง'));
                }
                const remove = makeElement('button', 'rounded px-2 py-1 font-semibold text-slate-600 hover:bg-slate-100', 'เอาออก');
                remove.type = 'button';
                remove.disabled = saving;
                remove.setAttribute('aria-label', 'เอา ' + (item.name || item.sku || item.barcode) + ' ออกจากรายการ');
                remove.addEventListener('click', () => {
                    if (saving) return;
                    draft.splice(index, 1);
                    ui.offerDraftStatus.textContent = '';
                    renderDraft();
                });
                row.append(detail, remove);
                return row;
            }));
            ui.offerDraftTotal.classList.toggle('hidden', !hasDraft);
            ui.offerDraftTotal.textContent = hasDraft
                ? 'ยอดรวม ' + money(global.WholesalePricing.totals(draft.map(({ item }) => item)).totalSatang) + ' บาท'
                : '';
        }

        function setCandidate(product, quantity, price) {
            let item = null;
            if (product && quantity >= 1 && quantity <= MAX_QUANTITY &&
                ['success', 'min_order_not_met'].includes(price?.status)) {
                try {
                    item = global.WholesalePricing.createLine(product, quantity);
                } catch (error) {
                    if (!(error instanceof RangeError)) throw error;
                }
            }
            candidate = history && item ? { item, belowMinimum: price.status === 'min_order_not_met' } : null;
            priorSelection = history && product && (product.sku || product.barcode)
                && Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= MAX_QUANTITY
                ? { sku: product.sku, barcode: product.barcode, quantity } : null;
            renderPreviousOffer();
            if (priorSelection && !historyLoaded) loadHistory();
            renderDraft();
            return item;
        }

        function renderPreviousOffer() {
            let previousItem = null;
            previousOffer = priorSelection && saved.find(offer => {
                previousItem = offer.items.find(item =>
                    item.quantity === priorSelection.quantity && sameItem(item, priorSelection)
                );
                return previousItem;
            });
            ui.offerPrevious.classList.toggle('hidden', !previousOffer);
            ui.offerPreviousPrice.textContent = previousOffer
                ? 'ราคาที่เคยเสนอ ' + money(previousItem.wholesaleUnitSatang) + ' บาท/ชิ้น' : '';
            ui.offerPreviousMeta.textContent = previousOffer
                ? [dateFormat.format(previousOffer.createdAt), previousOffer.customer].filter(Boolean).join(' • ') : '';
        }

        function addCandidate() {
            if (!candidate || !history || saving) return;
            const index = draft.findIndex(({ item }) => sameItem(item, candidate.item));
            if (index < 0 && draft.length >= MAX_ITEMS) {
                ui.offerDraftStatus.textContent = 'ใส่ได้ไม่เกิน ' + MAX_ITEMS + ' รายการต่อคำตอบ';
                return;
            }
            const next = [...draft];
            next[index < 0 ? next.length : index] = candidate;
            try {
                global.WholesalePricing.totals(next.map(({ item }) => item));
            } catch (error) {
                if (!(error instanceof RangeError)) throw error;
                ui.offerDraftStatus.textContent = 'ยอดรวมสูงเกินขอบเขต กรุณาลดจำนวนหรือแยกคำตอบ';
                return;
            }
            draft = next;
            ui.offerDraftStatus.textContent = '';
            clearSelectedProduct(true);
        }

        function renderHistory() {
            const query = ui.offerHistorySearch.value.trim().toLocaleLowerCase('th-TH');
            const quantityInput = ui.offerHistoryQty.value;
            const quantity = quantityInput ? Number(quantityInput) : null;
            const filtered = saved.filter(offer => {
                const customerMatches = offer.customer.toLocaleLowerCase('th-TH').includes(query);
                return offer.items.some(item =>
                    (quantity === null || item.quantity === quantity) &&
                    (!query || customerMatches || [item.name, item.sku, item.barcode]
                        .some(text => text.toLocaleLowerCase('th-TH').includes(query)))
                );
            });
            ui.offerHistoryStatus.textContent = filtered.length ? 'พบ ' + quantityText(filtered.length) + ' รายการ'
                : saved.length ? 'ไม่พบประวัติที่ตรงกับคำค้น' : 'ยังไม่มีประวัติราคาที่เสนอ';
            ui.offerHistoryList.replaceChildren(...filtered.map(offer => {
                const row = makeElement('li', 'py-2');
                const button = makeElement('button', 'w-full rounded-lg px-2 py-2 text-left hover:bg-slate-50');
                button.type = 'button';
                const first = offer.items[0];
                const itemTitle = first.name || first.sku || first.barcode;
                const more = offer.items.length > 1 ? ' และอีก ' + (offer.items.length - 1) + ' รายการ' : ' × ' + quantityText(first.quantity);
                const total = global.WholesalePricing.totals(offer.items).totalSatang;
                button.append(
                    makeElement('p', 'break-words font-semibold text-slate-800', itemTitle + more),
                    makeElement('p', 'break-words text-sm text-slate-600',
                        [dateFormat.format(offer.createdAt), offer.customer, money(total) + ' บาท'].filter(Boolean).join(' • '))
                );
                button.addEventListener('click', () => openDetails(offer));
                row.append(button);
                return row;
            }));
        }

        async function loadHistory() {
            const store = history;
            if (!store || historyLoading) return;
            const request = ++historyLoad;
            historyLoading = true;
            ui.offerHistoryStatus.textContent = 'กำลังโหลดประวัติ...';
            ui.offerHistoryRetry.classList.add('hidden');
            try {
                const records = await store.list();
                if (history !== store || historyLoad !== request) return;
                const byId = new Map([...records, ...saved].map(offer => [offer.id, offer]));
                saved = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
                historyLoaded = true;
                renderHistory();
                renderPreviousOffer();
            } catch (error) {
                if (history !== store || historyLoad !== request || clearOnDenied(error)) return;
                ui.offerHistoryStatus.textContent = 'โหลดประวัติไม่สำเร็จ';
                ui.offerHistoryRetry.classList.remove('hidden');
            } finally {
                if (history === store && historyLoad === request) historyLoading = false;
            }
        }

        function openDetails(offer) {
            if (!history) return;
            resetDetails();
            activeOffer = offer;
            ui.offerDetailMeta.textContent = [dateFormat.format(offer.createdAt), offer.customer].filter(Boolean).join(' • ');
            ui.offerDetailText.value = formattedOffer(offer.items);
            const { retailTotalSatang, discountSatang, totalSatang } = global.WholesalePricing.totals(offer.items);
            ui.offerPosBase.textContent = money(retailTotalSatang) + ' บาท';
            ui.offerPosTotal.textContent = money(totalSatang) + ' บาท';
            ui.offerPosDiscount.textContent = money(discountSatang) + ' บาท';
            ui.offerPosItems.replaceChildren(...offer.items.map(item => {
                const row = makeElement('li', 'py-2 text-sm');
                row.append(
                    makeElement('p', 'break-words font-semibold text-slate-800',
                        (item.name || item.sku || item.barcode) + ' × ' + quantityText(item.quantity) + ' ชิ้น'),
                    makeElement('p', 'break-all text-slate-600',
                        item.barcode ? 'บาร์โค้ด ' + item.barcode : item.sku ? 'ไม่มีบาร์โค้ด • SKU ' + item.sku : 'ไม่มีบาร์โค้ด')
                );
                return row;
            }));
            if (!ui.offerDetail.open) ui.offerDetail.showModal();
        }

        async function copyOffer() {
            const offer = activeOffer;
            if (!offer) return;
            try {
                await global.navigator.clipboard.writeText(ui.offerDetailText.value);
                if (activeOffer === offer) ui.offerDetailStatus.textContent = 'คัดลอกคำตอบแล้ว';
            } catch {
                if (activeOffer !== offer) return;
                ui.offerDetailText.focus();
                ui.offerDetailText.select();
                ui.offerDetailStatus.textContent = 'คัดลอกอัตโนมัติไม่สำเร็จ คัดลอกจากช่องข้อความได้เลย';
            }
        }

        async function saveDraft() {
            const store = history;
            const selectedAtSave = candidate;
            const fromBasket = draft.length > 0;
            const selection = fromBasket ? draft : selectedAtSave ? [selectedAtSave] : [];
            if (!store || saving || !selection.length) return;
            const payload = { customer: ui.offerCustomer.value.trim(), items: selection.map(({ item }) => item) };
            const signature = JSON.stringify(payload);
            try {
                if (pendingSave?.signature !== signature) pendingSave = { signature, id: store.newId() };
                saving = true;
                ui.offerDraftStatus.textContent = '';
                renderDraft();
                const offer = await store.save(pendingSave.id, payload);
                if (history !== store) return;
                saved = [offer, ...saved.filter(record => record.id !== offer.id)];
                pendingSave = null;
                draft = [];
                ui.offerCustomer.value = '';
                if (!fromBasket && candidate === selectedAtSave) clearSelectedProduct(false);
                openDetails(offer);
                await copyOffer();
            } catch (error) {
                if (history !== store || clearOnDenied(error)) return;
                ui.offerDraftStatus.textContent = 'บันทึกไม่สำเร็จ กรุณาลองอีกครั้ง';
            } finally {
                if (history === store) {
                    saving = false;
                    renderDraft();
                }
            }
        }

        function calculatePos(event) {
            event.preventDefault();
            if (!activeOffer) return;
            const input = ui.offerPosSubtotal.value;
            const { totalSatang } = global.WholesalePricing.totals(activeOffer.items);
            const subtotal = readBaht(input);
            ui.offerPosDiscount.textContent = '—';
            if (subtotal === null) {
                ui.offerPosStatus.textContent = 'กรอกยอดก่อนลดเป็นจำนวนเงิน เช่น 1,250.00';
            } else if (subtotal < totalSatang) {
                ui.offerPosStatus.textContent = 'ยอดใน Loyverse ต่ำกว่ายอดที่ตกลง กรุณาตรวจสอบสินค้า จำนวน และราคา';
            } else {
                ui.offerPosDiscount.textContent = money(subtotal - totalSatang) + ' บาท';
                ui.offerPosStatus.textContent = 'คำนวณจากยอดใน Loyverse ' + money(subtotal) + ' บาท';
            }
        }

        ui.offerAddBtn.addEventListener('click', addCandidate);
        ui.offerSaveBtn.addEventListener('click', saveDraft);
        ui.offerQuoteTab.addEventListener('click', () => setTab(false));
        ui.offerHistoryTab.addEventListener('click', () => {
            if (!history) return;
            setTab(true);
            loadHistory();
        });
        ui.offerHistoryRetry.addEventListener('click', loadHistory);
        ui.offerHistorySearch.addEventListener('input', renderHistory);
        ui.offerHistoryQty.addEventListener('input', renderHistory);
        ui.offerDetail.addEventListener('close', resetDetails);
        ui.offerDetailCopy.addEventListener('click', copyOffer);
        ui.offerPreviousBtn.addEventListener('click', () => {
            if (previousOffer) openDetails(previousOffer);
        });
        ui.offerPosBtn.addEventListener('click', () => {
            const hidden = ui.offerPos.classList.toggle('hidden');
            ui.offerPosBtn.setAttribute('aria-expanded', String(!hidden));
            if (!hidden) ui.offerPos.scrollIntoView({ block: 'nearest' });
        });
        ui.offerPosSubtotal.addEventListener('input', () => {
            if (!activeOffer) return;
            const { discountSatang } = global.WholesalePricing.totals(activeOffer.items);
            const anyInput = Boolean(ui.offerPosSubtotal.value.trim());
            ui.offerPosDiscount.textContent = anyInput ? '—' : money(discountSatang) + ' บาท';
            ui.offerPosStatus.textContent = anyInput ? 'กดคำนวณส่วนลดเพื่อใช้ยอดที่กรอก' : '';
        });
        ui.offerPosForm.addEventListener('submit', calculatePos);
        return { setUser, setCandidate };
    }

    global.WholesaleOffers = { create };
})(window);
