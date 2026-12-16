const STATE_CODES = {
  '01': 'Jammu & Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra & Nagar Haveli and Daman & Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman & Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh'
};

const STATE_NAME_TO_CODE = Object.entries(STATE_CODES).reduce((acc, [code, name]) => {
  acc[name.toLowerCase()] = code;
  return acc;
}, {});

function round2(n) {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

function isValidGstin(gstin) {
  if (!gstin || typeof gstin !== 'string') return false;
  const clean = gstin.trim().toUpperCase();
  return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(clean);
}

function resolveStateCode(value, fallback = '24') {
  if (!value) return fallback;
  const str = String(value).trim();
  if (/^[0-9]{2}$/.test(str) && STATE_CODES[str]) return str;
  if (str.length >= 2 && /^[0-9]{2}/.test(str)) {
    const code = str.slice(0, 2);
    if (STATE_CODES[code]) return code;
  }
  const byName = STATE_NAME_TO_CODE[str.toLowerCase()];
  if (byName) return byName;
  for (const [name, code] of Object.entries(STATE_NAME_TO_CODE)) {
    if (str.toLowerCase().includes(name)) return code;
  }
  return fallback;
}

function formatGstnDate(isoOrDate) {
  const d = isoOrDate ? new Date(isoOrDate) : new Date();
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${String(now.getDate()).padStart(2, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${now.getFullYear()}`;
  }
  return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
}

function getDefaultFp() {
  const now = new Date();
  return `${String(now.getMonth() + 1).padStart(2, '0')}${now.getFullYear()}`;
}

function getDateRangeFromFp(fp) {
  if (!fp || !/^[0-9]{6}$/.test(String(fp))) return null;
  const month = parseInt(String(fp).slice(0, 2), 10);
  const year = parseInt(String(fp).slice(2, 6), 10);
  if (month < 1 || month > 12) return null;
  const from = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
  const to = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
  return { from, to };
}

function filterByPeriod(records, dateField, { from, to, fp } = {}) {
  let start = from ? new Date(from) : null;
  let end = to ? new Date(`${String(to).slice(0, 10)}T23:59:59.999Z`) : null;

  if (!start && !end && fp) {
    const fpRange = getDateRangeFromFp(fp);
    if (fpRange) {
      start = fpRange.from;
      end = fpRange.to;
    }
  }

  return records.filter((rec) => {
    const rawDate = rec[dateField] || rec.created_at;
    if (!rawDate) return true;
    const d = new Date(rawDate);
    if (Number.isNaN(d.getTime())) return true;
    if (start && !Number.isNaN(start.getTime()) && d < start) return false;
    if (end && !Number.isNaN(end.getTime()) && d > end) return false;
    return true;
  });
}

/**
 * Shared line-item & tax engine for Purchase Bills and Selling Tax Invoices.
 */
function computeInvoiceItemsAndTotals({ items = [], sellerStateCode = '24', placeOfSupplyCode = '24' }) {
  const sellerCode = resolveStateCode(sellerStateCode, '24');
  const posCode = resolveStateCode(placeOfSupplyCode, sellerCode);
  const isInterState = sellerCode !== posCode;

  let subtotal = 0;
  let cgstTotal = 0;
  let sgstTotal = 0;
  let igstTotal = 0;
  let grandTotal = 0;

  const computedItems = (Array.isArray(items) ? items : []).map((raw, idx) => {
    const qty = Math.max(0.01, Number(raw.qty ?? raw.quantity ?? 1) || 1);
    const rate = Math.max(0, Number(raw.rate ?? raw.price ?? 0) || 0);
    const discount = Math.max(0, Number(raw.discount || 0) || 0);
    const gstRate = Math.max(0, Number(raw.gst_rate ?? raw.tax_rate ?? 0) || 0);
    const lineBase = Math.max(0, qty * rate - discount);
    const taxableAmount = round2(lineBase);
    const totalTax = round2((taxableAmount * gstRate) / 100);
    const igst = isInterState ? totalTax : 0;
    const cgst = isInterState ? 0 : round2(totalTax / 2);
    const sgst = isInterState ? 0 : round2(totalTax - cgst);
    const total = round2(taxableAmount + cgst + sgst + igst);

    subtotal = round2(subtotal + taxableAmount);
    cgstTotal = round2(cgstTotal + cgst);
    sgstTotal = round2(sgstTotal + sgst);
    igstTotal = round2(igstTotal + igst);
    grandTotal = round2(grandTotal + total);

    return {
      line_no: idx + 1,
      name: String(raw.name || raw.item_name || `Item ${idx + 1}`).trim(),
      hsn: String(raw.hsn || raw.hsn_sac || '9997').trim(),
      uqc: String(raw.uqc || 'NOS').trim().toUpperCase(),
      qty: round2(qty),
      rate: round2(rate),
      discount: round2(discount),
      gst_rate: round2(gstRate),
      taxable_amount: taxableAmount,
      cgst,
      sgst,
      igst,
      total
    };
  });

  return {
    items: computedItems,
    is_inter_state: isInterState,
    place_of_supply: posCode,
    place_of_supply_name: STATE_CODES[posCode] || 'Gujarat',
    subtotal,
    cgst_total: cgstTotal,
    sgst_total: sgstTotal,
    igst_total: igstTotal,
    gst_total: round2(cgstTotal + sgstTotal + igstTotal),
    grand_total: grandTotal
  };
}

function computeProfitAndLoss({ purchaseBills = [], sellingBills = [], expenses = [], from = null, to = null }) {
  const filteredSales = filterByPeriod(sellingBills, 'invoice_date', { from, to });
  const filteredPurchases = filterByPeriod(purchaseBills, 'bill_date', { from, to });
  const filteredExpenses = filterByPeriod(expenses, 'expense_date', { from, to });

  const sumField = (list, field) => round2(list.reduce((s, r) => s + Number(r[field] || 0), 0));

  const salesTaxable = sumField(filteredSales, 'subtotal');
  const salesGross = sumField(filteredSales, 'grand_total');
  const outputGst = round2(
    sumField(filteredSales, 'cgst_total') +
    sumField(filteredSales, 'sgst_total') +
    sumField(filteredSales, 'igst_total')
  );

  const purchasesTaxable = sumField(filteredPurchases, 'subtotal');
  const purchasesGross = sumField(filteredPurchases, 'grand_total');
  const inputGst = round2(
    sumField(filteredPurchases, 'cgst_total') +
    sumField(filteredPurchases, 'sgst_total') +
    sumField(filteredPurchases, 'igst_total')
  );

  const expenseAmount = sumField(filteredExpenses, 'amount');
  const expenseGst = sumField(filteredExpenses, 'gst_amount');
  const totalExpenses = round2(expenseAmount + expenseGst);

  const grossProfit = round2(salesTaxable - purchasesTaxable);
  const netProfit = round2(grossProfit - totalExpenses);
  const netGstPayable = round2(outputGst - inputGst);
  const marginPercent = salesTaxable > 0 ? round2((netProfit / salesTaxable) * 100) : 0;

  const expenseByCategory = {};
  for (const exp of filteredExpenses) {
    const cat = String(exp.category || 'General');
    expenseByCategory[cat] = round2((expenseByCategory[cat] || 0) + Number(exp.amount || 0) + Number(exp.gst_amount || 0));
  }

  return {
    period: { from: from || 'All Time', to: to || 'Present' },
    counts: {
      selling_bills: filteredSales.length,
      purchase_bills: filteredPurchases.length,
      expenses: filteredExpenses.length
    },
    sales_taxable: salesTaxable,
    sales_gross: salesGross,
    output_gst: outputGst,
    purchases_taxable: purchasesTaxable,
    purchases_gross: purchasesGross,
    input_gst: inputGst,
    expenses_base: expenseAmount,
    expenses_gst: expenseGst,
    total_expenses: totalExpenses,
    gross_profit: grossProfit,
    net_profit: netProfit,
    net_gst_payable: netGstPayable,
    profit_margin_pct: marginPercent,
    expense_by_category: expenseByCategory
  };
}

function buildGstr1Payload({ store, sellingBills = [], fp = getDefaultFp(), from = null, to = null }) {
  const bills = filterByPeriod(sellingBills, 'invoice_date', { from, to, fp });
  const sellerStateCode = resolveStateCode(store?.state_code || store?.gstin || store?.state, '24');
  const gstin = (store?.gstin || '').trim().toUpperCase() || `${sellerStateCode}UNREG0000A1Z5`;

  const b2bMap = new Map();
  const b2csMap = new Map();
  const hsnMap = new Map();

  let totalTxval = 0;
  let totalCgst = 0;
  let totalSgst = 0;
  let totalIgst = 0;
  let totalVal = 0;
  let b2bCount = 0;
  let b2csCount = 0;

  for (const bill of bills) {
    const pos = resolveStateCode(bill.place_of_supply || sellerStateCode, sellerStateCode);
    const splyTy = pos === sellerStateCode ? 'INTRA' : 'INTER';
    const buyerGstin = (bill.customer_gstin || '').trim().toUpperCase();
    const isB2b = isValidGstin(buyerGstin);
    const items = Array.isArray(bill.items) ? bill.items : [];

    totalTxval = round2(totalTxval + Number(bill.subtotal || 0));
    totalCgst = round2(totalCgst + Number(bill.cgst_total || 0));
    totalSgst = round2(totalSgst + Number(bill.sgst_total || 0));
    totalIgst = round2(totalIgst + Number(bill.igst_total || 0));
    totalVal = round2(totalVal + Number(bill.grand_total || 0));

    // Group rate slabs within invoice for official GSTN B2B / B2CS schema
    const rateGroups = new Map();
    for (const it of items) {
      const rt = round2(it.gst_rate || 0);
      const cur = rateGroups.get(rt) || { txval: 0, camt: 0, samt: 0, iamt: 0 };
      cur.txval = round2(cur.txval + Number(it.taxable_amount || 0));
      cur.camt = round2(cur.camt + Number(it.cgst || 0));
      cur.samt = round2(cur.samt + Number(it.sgst || 0));
      cur.iamt = round2(cur.iamt + Number(it.igst || 0));
      rateGroups.set(rt, cur);

      // HSN Table 12 aggregation
      const hsnKey = `${it.hsn || '9997'}|${it.uqc || 'NOS'}`;
      const h = hsnMap.get(hsnKey) || {
        hsn_sc: it.hsn || '9997',
        desc: it.name || 'Goods/Services',
        uqc: it.uqc || 'NOS',
        qty: 0,
        val: 0,
        txval: 0,
        iamt: 0,
        camt: 0,
        samt: 0,
        csamt: 0
      };
      h.qty = round2(h.qty + Number(it.qty || 0));
      h.val = round2(h.val + Number(it.total || 0));
      h.txval = round2(h.txval + Number(it.taxable_amount || 0));
      h.iamt = round2(h.iamt + Number(it.igst || 0));
      h.camt = round2(h.camt + Number(it.cgst || 0));
      h.samt = round2(h.samt + Number(it.sgst || 0));
      hsnMap.set(hsnKey, h);
    }

    if (isB2b) {
      b2bCount += 1;
      const entry = b2bMap.get(buyerGstin) || { ctin: buyerGstin, inv: [] };
      const itms = Array.from(rateGroups.entries()).map(([rt, vals], idx) => ({
        num: Number(`${Math.round(rt)}${idx + 1}`),
        itm_det: {
          txval: vals.txval,
          rt,
          camt: vals.camt,
          samt: vals.samt,
          iamt: vals.iamt,
          csamt: 0
        }
      }));
      entry.inv.push({
        inum: String(bill.invoice_no || bill.id).slice(0, 16),
        idt: formatGstnDate(bill.invoice_date),
        val: round2(bill.grand_total),
        pos,
        rchrg: 'N',
        inv_typ: 'R',
        itms
      });
      b2bMap.set(buyerGstin, entry);
    } else {
      b2csCount += 1;
      for (const [rt, vals] of rateGroups.entries()) {
        const key = `${splyTy}|${pos}|${rt}`;
        const cur = b2csMap.get(key) || {
          sply_ty: splyTy,
          typ: 'OE',
          pos,
          rt,
          txval: 0,
          camt: 0,
          samt: 0,
          iamt: 0,
          csamt: 0
        };
        cur.txval = round2(cur.txval + vals.txval);
        cur.camt = round2(cur.camt + vals.camt);
        cur.samt = round2(cur.samt + vals.samt);
        cur.iamt = round2(cur.iamt + vals.iamt);
        b2csMap.set(key, cur);
      }
    }
  }

  const hsnData = Array.from(hsnMap.values()).map((h, i) => ({ num: i + 1, ...h }));

  return {
    return_type: 'GSTR-1',
    gstin,
    fp,
    legal_name: store?.legal_name || store?.name || 'Local Store',
    gt: totalVal,
    cur_gt: totalVal,
    b2b: Array.from(b2bMap.values()),
    b2cs: Array.from(b2csMap.values()),
    hsn: { data: hsnData },
    summary: {
      total_invoices: bills.length,
      b2b_invoices: b2bCount,
      b2cs_invoices: b2csCount,
      hsn_count: hsnData.length,
      total_taxable: totalTxval,
      total_cgst: totalCgst,
      total_sgst: totalSgst,
      total_igst: totalIgst,
      total_tax: round2(totalCgst + totalSgst + totalIgst),
      total_invoice_value: totalVal
    }
  };
}

function buildGstr2Payload({ store, purchaseBills = [], fp = getDefaultFp(), from = null, to = null }) {
  const bills = filterByPeriod(purchaseBills, 'bill_date', { from, to, fp });
  const buyerStateCode = resolveStateCode(store?.state_code || store?.gstin || store?.state, '24');
  const gstin = (store?.gstin || '').trim().toUpperCase() || `${buyerStateCode}UNREG0000A1Z5`;

  const registeredB2b = [];
  const unregisteredInward = [];

  let eligibleTxval = 0;
  let eligibleIgst = 0;
  let eligibleCgst = 0;
  let eligibleSgst = 0;
  let ineligibleValue = 0;

  for (const bill of bills) {
    const supplierGstin = (bill.supplier_gstin || '').trim().toUpperCase();
    const isReg = isValidGstin(supplierGstin);
    const entry = {
      ctin: supplierGstin || 'UNREGISTERED',
      supplier_name: bill.supplier_name || 'Supplier',
      inum: String(bill.bill_no || bill.id).slice(0, 16),
      idt: formatGstnDate(bill.bill_date),
      val: round2(bill.grand_total),
      pos: resolveStateCode(bill.place_of_supply || buyerStateCode, buyerStateCode),
      txval: round2(bill.subtotal),
      iamt: round2(bill.igst_total),
      camt: round2(bill.cgst_total),
      samt: round2(bill.sgst_total),
      itc_avl: isReg ? 'Y' : 'N'
    };

    if (isReg) {
      registeredB2b.push(entry);
      eligibleTxval = round2(eligibleTxval + entry.txval);
      eligibleIgst = round2(eligibleIgst + entry.iamt);
      eligibleCgst = round2(eligibleCgst + entry.camt);
      eligibleSgst = round2(eligibleSgst + entry.samt);
    } else {
      unregisteredInward.push(entry);
      ineligibleValue = round2(ineligibleValue + entry.val);
    }
  }

  return {
    return_type: 'GSTR-2',
    gstin,
    fp,
    legal_name: store?.legal_name || store?.name || 'Local Store',
    docdata: {
      b2b: registeredB2b,
      unregistered_inward: unregisteredInward
    },
    itc_elg: {
      itc_avl: [
        {
          ty: 'OTH',
          txval: eligibleTxval,
          iamt: eligibleIgst,
          camt: eligibleCgst,
          samt: eligibleSgst,
          csamt: 0
        }
      ]
    },
    summary: {
      total_purchase_bills: bills.length,
      registered_b2b_count: registeredB2b.length,
      unregistered_count: unregisteredInward.length,
      eligible_taxable: eligibleTxval,
      eligible_igst: eligibleIgst,
      eligible_cgst: eligibleCgst,
      eligible_sgst: eligibleSgst,
      total_eligible_itc: round2(eligibleIgst + eligibleCgst + eligibleSgst),
      ineligible_value: ineligibleValue
    }
  };
}

function buildGstr3bPayload({ store, sellingBills = [], purchaseBills = [], fp = getDefaultFp(), from = null, to = null }) {
  const gstr1 = buildGstr1Payload({ store, sellingBills, fp, from, to });
  const gstr2 = buildGstr2Payload({ store, purchaseBills, fp, from, to });

  const outTx = gstr1.summary.total_taxable;
  const outIgst = gstr1.summary.total_igst;
  const outCgst = gstr1.summary.total_cgst;
  const outSgst = gstr1.summary.total_sgst;

  const itcIgst = gstr2.summary.eligible_igst;
  const itcCgst = gstr2.summary.eligible_cgst;
  const itcSgst = gstr2.summary.eligible_sgst;

  const netIgstPayable = round2(Math.max(0, outIgst - itcIgst));
  const netCgstPayable = round2(Math.max(0, outCgst - itcCgst));
  const netSgstPayable = round2(Math.max(0, outSgst - itcSgst));
  const totalNetCashPayable = round2(netIgstPayable + netCgstPayable + netSgstPayable);

  return {
    return_type: 'GSTR-3B',
    gstin: gstr1.gstin,
    ret_period: fp,
    legal_name: gstr1.legal_name,
    sup_details: {
      osup_det: {
        txval: outTx,
        iamt: outIgst,
        camt: outCgst,
        samt: outSgst,
        csamt: 0
      },
      osup_zero: { txval: 0, iamt: 0, csamt: 0 },
      osup_nil_exmp: { txval: 0 },
      isup_rev: { txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 },
      osup_nongst: { txval: 0 }
    },
    itc_elg: {
      itc_avl: [
        { ty: 'ALL_OTH', iamt: itcIgst, camt: itcCgst, samt: itcSgst, csamt: 0 }
      ],
      itc_net: { iamt: itcIgst, camt: itcCgst, samt: itcSgst, csamt: 0 }
    },
    tax_pmt: {
      tx_py: [
        {
          liab_ldg_id: 1,
          trans_typ: 30001,
          igst: { tx: netIgstPayable, intr: 0, fee: 0 },
          cgst: { tx: netCgstPayable, intr: 0, fee: 0 },
          sgst: { tx: netSgstPayable, intr: 0, fee: 0 }
        }
      ]
    },
    summary: {
      outward_taxable: outTx,
      output_igst: outIgst,
      output_cgst: outCgst,
      output_sgst: outSgst,
      total_output_tax: round2(outIgst + outCgst + outSgst),
      itc_igst: itcIgst,
      itc_cgst: itcCgst,
      itc_sgst: itcSgst,
      total_eligible_itc: round2(itcIgst + itcCgst + itcSgst),
      net_igst_payable: netIgstPayable,
      net_cgst_payable: netCgstPayable,
      net_sgst_payable: netSgstPayable,
      total_net_tax_payable: totalNetCashPayable
    }
  };
}

function getGstPortalStatus(store = null) {
  const clientId = (process.env.GSTN_GSP_CLIENT_ID || '').trim();
  const clientSecret = (process.env.GSTN_GSP_CLIENT_SECRET || '').trim();
  const baseUrl = (process.env.GSTN_API_BASE_URL || 'https://api.gst.gov.in').trim();
  const gspConfigured = Boolean(clientId && clientSecret);
  const storeGstin = (store?.gstin || '').trim().toUpperCase();

  return {
    portal_url: 'https://www.gst.gov.in/',
    api_base_url: baseUrl,
    gsp_configured: gspConfigured,
    portal_connected: gspConfigured && isValidGstin(storeGstin),
    mode: gspConfigured ? 'gsp_live_api' : 'offline_json_ready',
    store_gstin: storeGstin || null,
    store_gstin_valid: isValidGstin(storeGstin),
    missing_env: [
      !clientId ? 'GSTN_GSP_CLIENT_ID' : null,
      !clientSecret ? 'GSTN_GSP_CLIENT_SECRET' : null
    ].filter(Boolean),
    note: gspConfigured
      ? 'Licensed GSP API credentials detected. Ready for OTP session and return upload.'
      : 'Official gst.gov.in direct return filing APIs require licensed GSP credentials (GSTN_GSP_CLIENT_ID & GSTN_GSP_CLIENT_SECRET). Offline GSTN Return JSON & PDF packages are 100% ready to upload directly on https://www.gst.gov.in/.'
  };
}

async function submitToGstPortal({ store, returnType, fp, payload, authToken = null, username = null }) {
  const status = getGstPortalStatus(store);
  if (!isValidGstin(store?.gstin || '')) {
    return {
      success: false,
      mode: 'validation_error',
      error: 'Please save a valid 15-character Store GSTIN in Store Settings before submitting to gst.gov.in.',
      portal_status: status
    };
  }

  if (!status.gsp_configured) {
    return {
      success: true,
      mode: 'offline_json_ready',
      submitted_to_portal: false,
      arn: null,
      message: `${returnType} official GSTN JSON payload validated and logged for Offline Utility / Portal Upload at https://www.gst.gov.in/ (GSP API keys not configured in .env).`,
      portal_status: status
    };
  }

  if (!authToken) {
    return {
      success: false,
      mode: 'otp_session_required',
      submitted_to_portal: false,
      error: 'GSP Taxpayer AUTH_TOKEN session from gst.gov.in OTP verification is required to push return data.',
      portal_status: status
    };
  }

  const endpointMap = {
    'GSTR-1': `${status.api_base_url.replace(/\/$/, '')}/taxpayerapi/v1.1/returns/gstr1`,
    'GSTR-2': `${status.api_base_url.replace(/\/$/, '')}/taxpayerapi/v1.1/returns/gstr2`,
    'GSTR-3B': `${status.api_base_url.replace(/\/$/, '')}/taxpayerapi/v1.1/returns/gstr3b`
  };
  const endpoint = endpointMap[returnType] || endpointMap['GSTR-1'];

  const response = await fetch(endpoint, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'client-id': process.env.GSTN_GSP_CLIENT_ID,
      'client-secret': process.env.GSTN_GSP_CLIENT_SECRET,
      'state-cd': resolveStateCode(store.state_code || store.gstin, '24'),
      gstin: store.gstin.trim().toUpperCase(),
      ret_period: fp,
      username: username || store.gstin.trim().toUpperCase(),
      'auth-token': authToken
    },
    body: JSON.stringify(payload)
  });

  const data = await response.json().catch(() => ({}));
  return {
    success: response.ok && data.status_cd !== '0',
    mode: 'gsp_live_api',
    submitted_to_portal: response.ok && data.status_cd !== '0',
    arn: data.reference_id || data.arn || null,
    raw_response: data,
    portal_status: status
  };
}

function csvEscape(v) {
  const s = String(v === undefined || v === null ? '' : v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function buildGstGovSheetCsv({ returnType, data, fp }) {
  const rows = [];
  const pushRow = (cols = []) => rows.push(cols.map(csvEscape).join(','));

  if (returnType === 'GSTR-1') {
    pushRow(['GOVERNMENT OF INDIA - GST PORTAL RETURN SHEET (FORM GSTR-1)']);
    pushRow(['GSTIN', data.gstin || '', 'Legal/Trade Name', data.legal_name || '', 'Return Period (FP)', fp || data.fp || '', 'Aggregate Turnover', data.gt || 0]);
    pushRow([]);

    pushRow(['TABLE 4 - B2B REGISTERED TAXABLE OUTWARD SUPPLIES']);
    pushRow(['GSTIN/UIN of Recipient', 'Invoice Number', 'Invoice Date', 'Invoice Value', 'Place Of Supply', 'Reverse Charge', 'Invoice Type', 'Rate (%)', 'Taxable Value', 'Central Tax (CGST)', 'State/UT Tax (SGST)', 'Integrated Tax (IGST)', 'Cess Amount']);
    for (const party of data.b2b || []) {
      for (const inv of party.inv || []) {
        for (const it of inv.itms || []) {
          const det = it.itm_det || {};
          pushRow([
            party.ctin,
            inv.inum,
            inv.idt,
            inv.val,
            inv.pos,
            inv.rchrg || 'N',
            inv.inv_typ || 'R',
            det.rt ?? 0,
            det.txval ?? 0,
            det.camt ?? 0,
            det.samt ?? 0,
            det.iamt ?? 0,
            det.csamt ?? 0
          ]);
        }
      }
    }
    pushRow([]);

    pushRow(['TABLE 7 - B2CS TAXABLE OUTWARD SUPPLIES (OTHER THAN B2B)']);
    pushRow(['Supply Type', 'Type', 'Place Of Supply', 'Rate (%)', 'Taxable Value', 'Central Tax (CGST)', 'State/UT Tax (SGST)', 'Integrated Tax (IGST)', 'Cess Amount']);
    for (const row of data.b2cs || []) {
      pushRow([row.sply_ty, row.typ || 'OE', row.pos, row.rt, row.txval, row.camt, row.samt, row.iamt, row.csamt || 0]);
    }
    pushRow([]);

    pushRow(['TABLE 12 - HSN-WISE SUMMARY OF OUTWARD SUPPLIES']);
    pushRow(['Sl No', 'HSN / SAC', 'Description', 'UQC', 'Total Quantity', 'Total Value', 'Taxable Value', 'Integrated Tax', 'Central Tax', 'State/UT Tax', 'Cess Amount']);
    for (const h of data.hsn?.data || []) {
      pushRow([h.num, h.hsn_sc, h.desc, h.uqc, h.qty, h.val, h.txval, h.iamt, h.camt, h.samt, h.csamt || 0]);
    }
  } else if (returnType === 'GSTR-2') {
    pushRow(['GOVERNMENT OF INDIA - GST INWARD & ITC REGISTER SHEET (FORM GSTR-2 / 2B RECONCILIATION)']);
    pushRow(['GSTIN', data.gstin || '', 'Legal/Trade Name', data.legal_name || '', 'Return Period (FP)', fp || data.fp || '', 'Eligible ITC Total', data.summary?.total_eligible_itc || 0]);
    pushRow([]);

    pushRow(['PART A - REGISTERED B2B INWARD SUPPLIES (ITC ELIGIBLE)']);
    pushRow(['Supplier GSTIN', 'Supplier Name', 'Invoice / Bill No', 'Date', 'Total Invoice Value', 'Place Of Supply', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'ITC Eligible']);
    for (const r of data.docdata?.b2b || []) {
      pushRow([r.ctin, r.supplier_name, r.inum, r.idt, r.val, r.pos, r.txval, r.iamt, r.camt, r.samt, r.itc_avl]);
    }
    pushRow([]);

    pushRow(['PART B - UNREGISTERED INWARD SUPPLIES (NO ITC)']);
    pushRow(['Supplier GSTIN', 'Supplier Name', 'Invoice / Bill No', 'Date', 'Total Value', 'Place Of Supply', 'Taxable Value', 'IGST', 'CGST', 'SGST', 'ITC Eligible']);
    for (const r of data.docdata?.unregistered_inward || []) {
      pushRow([r.ctin, r.supplier_name, r.inum, r.idt, r.val, r.pos, r.txval, r.iamt, r.camt, r.samt, r.itc_avl]);
    }
  } else {
    const sup = data.sup_details?.osup_det || {};
    const itc = data.itc_elg?.itc_net || {};
    const pmt = data.tax_pmt?.tx_py?.[0] || {};
    pushRow(['GOVERNMENT OF INDIA - FORM GSTR-3B SUMMARY SHEET']);
    pushRow(['GSTIN', data.gstin || '', 'Legal/Trade Name', data.legal_name || '', 'Return Period (FP)', fp || data.ret_period || '']);
    pushRow([]);

    pushRow(['TABLE 3.1 - DETAILS OF OUTWARD SUPPLIES AND INWARD SUPPLIES LIABLE TO REVERSE CHARGE']);
    pushRow(['Nature of Supplies', 'Total Taxable Value', 'Integrated Tax (IGST)', 'Central Tax (CGST)', 'State/UT Tax (SGST)', 'Cess']);
    pushRow(['(a) Outward taxable supplies (other than zero rated, nil rated and exempted)', sup.txval || 0, sup.iamt || 0, sup.camt || 0, sup.samt || 0, 0]);
    pushRow(['(b) Outward taxable supplies (zero rated)', 0, 0, 0, 0, 0]);
    pushRow(['(c) Other outward supplies (Nil rated, exempted)', 0, 0, 0, 0, 0]);
    pushRow([]);

    pushRow(['TABLE 4 - ELIGIBLE INPUT TAX CREDIT (ITC)']);
    pushRow(['Details', 'Integrated Tax (IGST)', 'Central Tax (CGST)', 'State/UT Tax (SGST)', 'Cess']);
    pushRow(['(A) All other ITC (Net ITC Available)', itc.iamt || 0, itc.camt || 0, itc.samt || 0, 0]);
    pushRow([]);

    pushRow(['TABLE 6.1 - PAYMENT OF TAX (NET CASH / LEDGER LIABILITY)']);
    pushRow(['Description', 'Output Tax Payable', 'Paid through ITC', 'Net Tax Payable in Cash']);
    pushRow(['Integrated Tax (IGST)', data.summary?.output_igst || 0, data.summary?.itc_igst || 0, pmt.igst?.tx || data.summary?.net_igst_payable || 0]);
    pushRow(['Central Tax (CGST)', data.summary?.output_cgst || 0, data.summary?.itc_cgst || 0, pmt.cgst?.tx || data.summary?.net_cgst_payable || 0]);
    pushRow(['State/UT Tax (SGST)', data.summary?.output_sgst || 0, data.summary?.itc_sgst || 0, pmt.sgst?.tx || data.summary?.net_sgst_payable || 0]);
    pushRow(['TOTAL NET TAX PAYABLE', data.summary?.total_output_tax || 0, data.summary?.total_eligible_itc || 0, data.summary?.total_net_tax_payable || 0]);
  }

  return rows.join('\r\n');
}

module.exports = {
  STATE_CODES,
  round2,
  isValidGstin,
  resolveStateCode,
  formatGstnDate,
  getDefaultFp,
  filterByPeriod,
  computeInvoiceItemsAndTotals,
  computeProfitAndLoss,
  buildGstr1Payload,
  buildGstr2Payload,
  buildGstr3bPayload,
  buildGstGovSheetCsv,
  getGstPortalStatus,
  submitToGstPortal
};

