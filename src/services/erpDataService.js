const { v4: uuidv4 } = require('uuid');
const { db } = require('../config/firebase');
const { executeDataConnect, toUUID } = require('../config/dataconnect');
const { Store } = require('../models');
const {
  computeInvoiceItemsAndTotals,
  resolveStateCode,
  round2
} = require('./gstService');

const COLLECTIONS = {
  PURCHASE_BILLS: 'purchase_bills',
  SELLING_BILLS: 'selling_bills',
  EXPENSES: 'expenses',
  ADDRESSES: 'customer_addresses',
  ORDERS: 'orders',
  GST_SUBMISSIONS: 'gst_portal_submissions',
  DELIVERY_BOYS: 'delivery_boys',
  MEETINGS: 'meetings',
  TEAM_MEMBERS: 'team_members',
  TEAM_TASKS: 'team_tasks'
};

function normUuid(v) {
  return String(v || '').replace(/-/g, '').toLowerCase();
}

function safeParseJson(str, fallback = []) {
  if (Array.isArray(str)) return str;
  try {
    const parsed = JSON.parse(str || '[]');
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// Data Connect Mappers (Cloud SQL PostgreSQL <-> Unified App Records)
// ---------------------------------------------------------------------------
function mapPurchaseFromSql(r) {
  return {
    id: r.id,
    store_id: r.storeId,
    owner_id: r.ownerId || '',
    bill_no: r.billNo,
    bill_date: r.billDate,
    supplier_name: r.supplierName,
    supplier_gstin: r.supplierGstin || '',
    supplier_phone: r.supplierPhone || '',
    place_of_supply: r.placeOfSupply || '24',
    place_of_supply_name: r.placeOfSupplyName || 'Gujarat',
    is_inter_state: Boolean(r.isInterState),
    items: safeParseJson(r.itemsJson, []),
    subtotal: Number(r.subtotal || 0),
    cgst_total: Number(r.cgstTotal || 0),
    sgst_total: Number(r.sgstTotal || 0),
    igst_total: Number(r.igstTotal || 0),
    gst_total: Number(r.gstTotal || 0),
    grand_total: Number(r.grandTotal || 0),
    payment_mode: r.paymentMode || 'Bank / UPI',
    payment_status: r.paymentStatus || 'paid',
    notes: r.notes || '',
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapSellingFromSql(r) {
  return {
    id: r.id,
    store_id: r.storeId,
    owner_id: r.ownerId || '',
    order_id: r.orderId || null,
    customer_id: r.customerId || null,
    invoice_no: r.invoiceNo,
    invoice_date: r.invoiceDate,
    customer_name: r.customerName,
    customer_gstin: r.customerGstin || '',
    customer_phone: r.customerPhone || '',
    customer_address: r.customerAddress || '',
    supply_type: r.supplyType || 'B2CS',
    place_of_supply: r.placeOfSupply || '24',
    place_of_supply_name: r.placeOfSupplyName || 'Gujarat',
    is_inter_state: Boolean(r.isInterState),
    items: safeParseJson(r.itemsJson, []),
    subtotal: Number(r.subtotal || 0),
    cgst_total: Number(r.cgstTotal || 0),
    sgst_total: Number(r.sgstTotal || 0),
    igst_total: Number(r.igstTotal || 0),
    gst_total: Number(r.gstTotal || 0),
    grand_total: Number(r.grandTotal || 0),
    payment_mode: r.paymentMode || 'Cash / UPI',
    payment_status: r.paymentStatus || 'paid',
    notes: r.notes || '',
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapExpenseFromSql(r) {
  return {
    id: r.id,
    store_id: r.storeId,
    owner_id: r.ownerId || '',
    title: r.title,
    category: r.category,
    amount: Number(r.amount || 0),
    gst_amount: Number(r.gstAmount || 0),
    expense_date: r.expenseDate,
    payment_mode: r.paymentMode || 'Cash / UPI',
    notes: r.notes || '',
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapAddressFromSql(r) {
  return {
    id: r.id,
    user_id: r.userId,
    label: r.label,
    full_name: r.fullName || '',
    phone: r.phone || '',
    address_line: r.addressLine,
    landmark: r.landmark || '',
    city: r.city,
    state: r.state || 'Gujarat',
    pincode: r.pincode || '',
    latitude: r.latitude !== undefined && r.latitude !== null ? Number(r.latitude) : null,
    longitude: r.longitude !== undefined && r.longitude !== null ? Number(r.longitude) : null,
    is_default: Boolean(r.isDefault),
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapOrderFromSql(r) {
  return {
    id: toUUID(r.id) || r.id,
    order_no: r.orderNo,
    customer_id: r.customerId,
    customer_name: r.customerName,
    customer_phone: r.customerPhone || '',
    delivery_address: r.deliveryAddress,
    address_id: r.addressId || null,
    store_id: r.storeId,
    store_name: r.storeName,
    store_phone: r.storePhone || '',
    items: safeParseJson(r.itemsJson, []),
    subtotal: Number(r.subtotal || 0),
    gst_total: Number(r.gstTotal || 0),
    grand_total: Number(r.grandTotal || 0),
    payment_method: r.paymentMethod,
    notes: r.notes || '',
    status: r.status,
    cancel_reason: r.cancelReason || '',
    bill_id: r.billId || null,
    bill_no: r.billNo || null,
    delivery_boy_id: r.deliveryBoyId || null,
    delivery_boy_name: r.deliveryBoyName || '',
    delivery_boy_phone: r.deliveryBoyPhone || '',
    rider_lat: r.riderLat !== undefined && r.riderLat !== null ? Number(r.riderLat) : null,
    rider_lng: r.riderLng !== undefined && r.riderLng !== null ? Number(r.riderLng) : null,
    rider_updated_at: r.riderUpdatedAt || null,
    delivery_lat: r.deliveryLat !== undefined && r.deliveryLat !== null ? Number(r.deliveryLat) : null,
    delivery_lng: r.deliveryLng !== undefined && r.deliveryLng !== null ? Number(r.deliveryLng) : null,
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapDeliveryBoyFromSql(r) {
  return {
    id: toUUID(r.id) || r.id,
    store_id: r.storeId,
    name: r.name,
    phone: r.phone,
    vehicle_no: r.vehicleNo || '',
    vehicle_type: r.vehicleType || 'Bike',
    is_available: r.isAvailable !== false,
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapMeetingFromSql(r) {
  return {
    id: toUUID(r.id) || r.id,
    title: r.title,
    organizer_id: r.organizerId,
    organizer_name: r.organizerName,
    organizer_role: r.organizerRole,
    store_id: r.storeId || null,
    store_name: r.storeName || '',
    client_id: r.clientId,
    client_name: r.clientName,
    client_email: r.clientEmail || '',
    client_phone: r.clientPhone || '',
    scheduled_date: r.scheduledDate,
    scheduled_time: r.scheduledTime,
    meeting_mode: r.meetingMode || 'Video Call',
    meeting_link: r.meetingLink || '',
    agenda: r.agenda || '',
    status: r.status || 'scheduled',
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapTeamMemberFromSql(r) {
  return {
    id: toUUID(r.id) || r.id,
    store_id: r.storeId,
    owner_id: r.ownerId,
    user_id: r.userId || null,
    full_name: r.fullName,
    email: r.email,
    phone: r.phone || '',
    post: r.post || 'Staff Member',
    is_active: r.isActive !== false,
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapTeamTaskFromSql(r) {
  return {
    id: toUUID(r.id) || r.id,
    store_id: r.storeId,
    assigned_to_id: r.assignedToId,
    assigned_to_name: r.assignedToName,
    assigned_to_post: r.assignedToPost || '',
    created_by_id: r.createdById,
    title: r.title,
    description: r.description || '',
    priority: r.priority || 'medium',
    due_date: r.dueDate || '',
    status: r.status || 'pending',
    created_at: r.createdAt || new Date().toISOString(),
    updated_at: r.updatedAt || r.createdAt || new Date().toISOString()
  };
}

function mapGstSubFromSql(r) {
  return {
    id: r.id,
    store_id: r.storeId,
    gstin: r.gstin,
    return_type: r.returnType,
    fp: r.fp,
    mode: r.mode,
    status: r.status,
    arn: r.arn || null,
    note: r.note || '',
    created_at: r.createdAt || new Date().toISOString()
  };
}

async function syncDocToSql(collection, doc) {
  const id = toUUID(doc.id);
  try {
    if (collection === COLLECTIONS.PURCHASE_BILLS) {
      const m = `mutation UpsertPurchaseBill($data: PurchaseBill_Data!) { purchaseBill_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          storeId: toUUID(doc.store_id),
          ownerId: doc.owner_id ? toUUID(doc.owner_id) : null,
          billNo: doc.bill_no,
          billDate: doc.bill_date,
          supplierName: doc.supplier_name,
          supplierGstin: doc.supplier_gstin || '',
          supplierPhone: doc.supplier_phone || '',
          placeOfSupply: doc.place_of_supply || '24',
          placeOfSupplyName: doc.place_of_supply_name || 'Gujarat',
          isInterState: Boolean(doc.is_inter_state),
          itemsJson: JSON.stringify(doc.items || []),
          subtotal: Number(doc.subtotal || 0),
          cgstTotal: Number(doc.cgst_total || 0),
          sgstTotal: Number(doc.sgst_total || 0),
          igstTotal: Number(doc.igst_total || 0),
          gstTotal: Number(doc.gst_total || 0),
          grandTotal: Number(doc.grand_total || 0),
          paymentMode: doc.payment_mode || 'Bank / UPI',
          paymentStatus: doc.payment_status || 'paid',
          notes: doc.notes || ''
        }
      });
    } else if (collection === COLLECTIONS.SELLING_BILLS) {
      const m = `mutation UpsertSellingBill($data: SellingBill_Data!) { sellingBill_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          storeId: toUUID(doc.store_id),
          ownerId: doc.owner_id ? toUUID(doc.owner_id) : null,
          orderId: doc.order_id ? String(doc.order_id) : null,
          customerId: doc.customer_id ? String(doc.customer_id) : null,
          invoiceNo: doc.invoice_no,
          invoiceDate: doc.invoice_date,
          customerName: doc.customer_name,
          customerGstin: doc.customer_gstin || '',
          customerPhone: doc.customer_phone || '',
          customerAddress: doc.customer_address || '',
          supplyType: doc.supply_type || 'B2CS',
          placeOfSupply: doc.place_of_supply || '24',
          placeOfSupplyName: doc.place_of_supply_name || 'Gujarat',
          isInterState: Boolean(doc.is_inter_state),
          itemsJson: JSON.stringify(doc.items || []),
          subtotal: Number(doc.subtotal || 0),
          cgstTotal: Number(doc.cgst_total || 0),
          sgstTotal: Number(doc.sgst_total || 0),
          igstTotal: Number(doc.igst_total || 0),
          gstTotal: Number(doc.gst_total || 0),
          grandTotal: Number(doc.grand_total || 0),
          paymentMode: doc.payment_mode || 'Cash / UPI',
          paymentStatus: doc.payment_status || 'paid',
          notes: doc.notes || ''
        }
      });
    } else if (collection === COLLECTIONS.EXPENSES) {
      const m = `mutation UpsertExpense($data: Expense_Data!) { expense_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          storeId: toUUID(doc.store_id),
          ownerId: doc.owner_id ? toUUID(doc.owner_id) : null,
          title: doc.title,
          category: doc.category,
          amount: Number(doc.amount || 0),
          gstAmount: Number(doc.gst_amount || 0),
          expenseDate: doc.expense_date,
          paymentMode: doc.payment_mode || 'Cash / UPI',
          notes: doc.notes || ''
        }
      });
    } else if (collection === COLLECTIONS.ADDRESSES) {
      const m = `mutation UpsertCustomerAddress($data: CustomerAddress_Data!) { customerAddress_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          userId: toUUID(doc.user_id),
          label: doc.label || 'Home',
          fullName: doc.full_name || '',
          phone: doc.phone || '',
          addressLine: doc.address_line,
          landmark: doc.landmark || '',
          city: doc.city,
          state: doc.state || 'Gujarat',
          pincode: doc.pincode || '',
          latitude: doc.latitude !== null && doc.latitude !== undefined ? Number(doc.latitude) : null,
          longitude: doc.longitude !== null && doc.longitude !== undefined ? Number(doc.longitude) : null,
          isDefault: Boolean(doc.is_default)
        }
      });
    } else if (collection === COLLECTIONS.ORDERS) {
      const m = `mutation UpsertCustomerOrder($data: CustomerOrder_Data!) { customerOrder_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          orderNo: doc.order_no,
          customerId: toUUID(doc.customer_id),
          customerName: doc.customer_name,
          customerPhone: doc.customer_phone || '',
          deliveryAddress: doc.delivery_address,
          addressId: doc.address_id ? String(doc.address_id) : null,
          storeId: toUUID(doc.store_id),
          storeName: doc.store_name,
          storePhone: doc.store_phone || '',
          itemsJson: JSON.stringify(doc.items || []),
          subtotal: Number(doc.subtotal || 0),
          gstTotal: Number(doc.gst_total || 0),
          grandTotal: Number(doc.grand_total || 0),
          paymentMethod: doc.payment_method || 'Cash on Delivery',
          notes: doc.notes || '',
          status: doc.status || 'pending',
          cancelReason: doc.cancel_reason || '',
          billId: doc.bill_id ? String(doc.bill_id) : null,
          billNo: doc.bill_no ? String(doc.bill_no) : null,
          deliveryBoyId: doc.delivery_boy_id ? String(doc.delivery_boy_id) : null,
          deliveryBoyName: doc.delivery_boy_name ? String(doc.delivery_boy_name) : null,
          deliveryBoyPhone: doc.delivery_boy_phone ? String(doc.delivery_boy_phone) : null,
          riderLat: doc.rider_lat !== null && doc.rider_lat !== undefined ? Number(doc.rider_lat) : null,
          riderLng: doc.rider_lng !== null && doc.rider_lng !== undefined ? Number(doc.rider_lng) : null,
          riderUpdatedAt: doc.rider_updated_at ? String(doc.rider_updated_at) : null,
          deliveryLat: doc.delivery_lat !== null && doc.delivery_lat !== undefined ? Number(doc.delivery_lat) : null,
          deliveryLng: doc.delivery_lng !== null && doc.delivery_lng !== undefined ? Number(doc.delivery_lng) : null
        }
      });
    } else if (collection === COLLECTIONS.DELIVERY_BOYS) {
      const m = `mutation UpsertDeliveryBoy($data: DeliveryBoy_Data!) { deliveryBoy_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          storeId: toUUID(doc.store_id) || String(doc.store_id),
          name: String(doc.name || 'Rider'),
          phone: String(doc.phone || ''),
          vehicleNo: doc.vehicle_no || '',
          vehicleType: doc.vehicle_type || 'Bike',
          isAvailable: doc.is_available !== false
        }
      });
    } else if (collection === COLLECTIONS.MEETINGS) {
      const m = `mutation UpsertMeeting($data: Meeting_Data!) { meeting_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          title: String(doc.title || 'Client Meeting'),
          organizerId: toUUID(doc.organizer_id) || String(doc.organizer_id || ''),
          organizerName: String(doc.organizer_name || 'Organizer'),
          organizerRole: String(doc.organizer_role || 'dukandar'),
          storeId: doc.store_id ? (toUUID(doc.store_id) || String(doc.store_id)) : null,
          storeName: doc.store_name || '',
          clientId: toUUID(doc.client_id) || String(doc.client_id || ''),
          clientName: String(doc.client_name || 'Client'),
          clientEmail: doc.client_email || '',
          clientPhone: doc.client_phone || '',
          scheduledDate: String(doc.scheduled_date || ''),
          scheduledTime: String(doc.scheduled_time || ''),
          meetingMode: String(doc.meeting_mode || 'Video Call'),
          meetingLink: doc.meeting_link || '',
          agenda: doc.agenda || '',
          status: String(doc.status || 'scheduled')
        }
      });
    } else if (collection === COLLECTIONS.TEAM_MEMBERS) {
      const m = `mutation UpsertTeamMember($data: TeamMember_Data!) { teamMember_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          storeId: toUUID(doc.store_id) || String(doc.store_id || ''),
          ownerId: toUUID(doc.owner_id) || String(doc.owner_id || ''),
          userId: doc.user_id ? (toUUID(doc.user_id) || String(doc.user_id)) : null,
          fullName: String(doc.full_name || 'Employee'),
          email: String(doc.email || '').toLowerCase(),
          phone: doc.phone || '',
          post: String(doc.post || 'Staff Member'),
          isActive: doc.is_active !== false
        }
      });
    } else if (collection === COLLECTIONS.TEAM_TASKS) {
      const m = `mutation UpsertTeamTask($data: TeamTask_Data!) { teamTask_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          storeId: toUUID(doc.store_id) || String(doc.store_id || ''),
          assignedToId: toUUID(doc.assigned_to_id) || String(doc.assigned_to_id || ''),
          assignedToName: String(doc.assigned_to_name || 'Employee'),
          assignedToPost: doc.assigned_to_post || '',
          createdById: toUUID(doc.created_by_id) || String(doc.created_by_id || ''),
          title: String(doc.title || 'Task'),
          description: doc.description || '',
          priority: String(doc.priority || 'medium'),
          dueDate: doc.due_date || '',
          status: String(doc.status || 'pending')
        }
      });
    } else if (collection === COLLECTIONS.GST_SUBMISSIONS) {
      const m = `mutation UpsertGstPortalSubmission($data: GstPortalSubmission_Data!) { gstPortalSubmission_upsert(data: $data) }`;
      await executeDataConnect(m, {
        data: {
          id,
          storeId: toUUID(doc.store_id),
          gstin: doc.gstin,
          returnType: doc.return_type,
          fp: doc.fp,
          mode: doc.mode,
          status: doc.status,
          arn: doc.arn || null,
          note: doc.note || ''
        }
      });
    }
  } catch (err) {
    console.warn(`[Firebase DataConnect] syncDocToSql(${collection}) notice:`, err.message);
  }
}

async function listByField(collection, field, value, sortField = 'created_at') {
  if (!value) return [];
  const uuidVal = toUUID(value);

  // 1. Try Cloud SQL via Firebase Data Connect first
  try {
    let query = null;
    let varName = 'storeId';
    let listKey = null;
    let mapper = null;

    if (collection === COLLECTIONS.PURCHASE_BILLS && field === 'store_id') {
      listKey = 'purchaseBills';
      mapper = mapPurchaseFromSql;
      query = `query Q($storeId: UUID!) { purchaseBills(where: { storeId: { eq: $storeId } }, orderBy: [{ createdAt: DESC }]) { id storeId ownerId billNo billDate supplierName supplierGstin supplierPhone placeOfSupply placeOfSupplyName isInterState itemsJson subtotal cgstTotal sgstTotal igstTotal gstTotal grandTotal paymentMode paymentStatus notes createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.SELLING_BILLS && field === 'store_id') {
      listKey = 'sellingBills';
      mapper = mapSellingFromSql;
      query = `query Q($storeId: UUID!) { sellingBills(where: { storeId: { eq: $storeId } }, orderBy: [{ createdAt: DESC }]) { id storeId ownerId orderId customerId invoiceNo invoiceDate customerName customerGstin customerPhone customerAddress supplyType placeOfSupply placeOfSupplyName isInterState itemsJson subtotal cgstTotal sgstTotal igstTotal gstTotal grandTotal paymentMode paymentStatus notes createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.EXPENSES && field === 'store_id') {
      listKey = 'expenses';
      mapper = mapExpenseFromSql;
      query = `query Q($storeId: UUID!) { expenses(where: { storeId: { eq: $storeId } }, orderBy: [{ createdAt: DESC }]) { id storeId ownerId title category amount gstAmount expenseDate paymentMode notes createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.ADDRESSES && field === 'user_id') {
      varName = 'userId';
      listKey = 'customerAddresses';
      mapper = mapAddressFromSql;
      query = `query Q($userId: UUID!) { customerAddresses(where: { userId: { eq: $userId } }, orderBy: [{ createdAt: DESC }]) { id userId label fullName phone addressLine landmark city state pincode latitude longitude isDefault createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.ORDERS && (field === 'store_id' || field === 'customer_id')) {
      varName = field === 'store_id' ? 'storeId' : 'customerId';
      listKey = 'customerOrders';
      mapper = mapOrderFromSql;
      query = `query Q($${varName}: UUID!) { customerOrders(where: { ${varName}: { eq: $${varName} } }, orderBy: [{ createdAt: DESC }]) { id orderNo customerId customerName customerPhone deliveryAddress addressId storeId storeName storePhone itemsJson subtotal gstTotal grandTotal paymentMethod notes status cancelReason billId billNo deliveryBoyId deliveryBoyName deliveryBoyPhone riderLat riderLng riderUpdatedAt deliveryLat deliveryLng createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.DELIVERY_BOYS && field === 'store_id') {
      mapper = mapDeliveryBoyFromSql;
      const candidates = Array.from(new Set([String(value), toUUID(value), normUuid(value)].filter(Boolean)));
      query = `query Q($vals: [String!]!) { deliveryBoys(where: { storeId: { in: $vals } }, orderBy: [{ createdAt: DESC }]) { id storeId name phone vehicleNo vehicleType isAvailable createdAt updatedAt } }`;
      const res = await executeDataConnect(query, { vals: candidates });
      if (Array.isArray(res.data?.deliveryBoys)) {
        let existingMap = new Map();
        try {
          const fsDocs = await Promise.all(
            res.data.deliveryBoys.map((r) => db.collection(collection).doc(String(toUUID(r.id) || r.id)).get().catch(() => null))
          );
          fsDocs.forEach((d) => {
            if (d && d.exists) existingMap.set(String(d.id), d.data() || {});
          });
        } catch { }
        const sqlRows = res.data.deliveryBoys.map((r) => {
          const mappedRow = mapper(r);
          const extra = existingMap.get(String(mappedRow.id));
          return extra ? { ...extra, ...mappedRow } : mappedRow;
        });
        await Promise.all(sqlRows.map((row) => db.collection(collection).doc(String(row.id)).set(row, { merge: true }).catch(() => { })));
        return sqlRows;
      }
    } else if (collection === COLLECTIONS.MEETINGS && (field === 'client_id' || field === 'organizer_id' || field === 'store_id')) {
      varName = field === 'client_id' ? 'clientId' : (field === 'organizer_id' ? 'organizerId' : 'storeId');
      mapper = mapMeetingFromSql;
      const candidates = Array.from(new Set([String(value), toUUID(value), normUuid(value)].filter(Boolean)));
      query = `query Q($vals: [String!]!) { meetings(where: { ${varName}: { in: $vals } }, orderBy: [{ createdAt: DESC }]) { id title organizerId organizerName organizerRole storeId storeName clientId clientName clientEmail clientPhone scheduledDate scheduledTime meetingMode meetingLink agenda status createdAt updatedAt } }`;
      const res = await executeDataConnect(query, { vals: candidates });
      if (Array.isArray(res.data?.meetings)) {
        const sqlRows = res.data.meetings.map(mapper);
        await Promise.all(sqlRows.map((row) => db.collection(collection).doc(String(row.id)).set(row, { merge: true }).catch(() => { })));
        return sqlRows;
      }
    } else if (collection === COLLECTIONS.TEAM_MEMBERS && (field === 'store_id' || field === 'user_id' || field === 'email')) {
      mapper = mapTeamMemberFromSql;
      if (field === 'email') {
        query = `query Q($val: String!) { teamMembers(where: { email: { eq: $val } }, orderBy: [{ createdAt: DESC }]) { id storeId ownerId userId fullName email phone post isActive createdAt updatedAt } }`;
        const res = await executeDataConnect(query, { val: String(value).toLowerCase().trim() });
        if (Array.isArray(res.data?.teamMembers)) {
          return res.data.teamMembers.map(mapper);
        }
      } else {
        varName = field === 'store_id' ? 'storeId' : 'userId';
        const candidates = Array.from(new Set([String(value), toUUID(value), normUuid(value)].filter(Boolean)));
        query = `query Q($vals: [String!]!) { teamMembers(where: { ${varName}: { in: $vals } }, orderBy: [{ createdAt: DESC }]) { id storeId ownerId userId fullName email phone post isActive createdAt updatedAt } }`;
        const res = await executeDataConnect(query, { vals: candidates });
        if (Array.isArray(res.data?.teamMembers)) {
          const sqlRows = res.data.teamMembers.map(mapper);
          await Promise.all(sqlRows.map((row) => db.collection(collection).doc(String(row.id)).set(row, { merge: true }).catch(() => { })));
          return sqlRows;
        }
      }
    } else if (collection === COLLECTIONS.TEAM_TASKS && (field === 'store_id' || field === 'assigned_to_id')) {
      varName = field === 'store_id' ? 'storeId' : 'assignedToId';
      mapper = mapTeamTaskFromSql;
      const candidates = Array.from(new Set([String(value), toUUID(value), normUuid(value)].filter(Boolean)));
      query = `query Q($vals: [String!]!) { teamTasks(where: { ${varName}: { in: $vals } }, orderBy: [{ createdAt: DESC }]) { id storeId assignedToId assignedToName assignedToPost createdById title description priority dueDate status createdAt updatedAt } }`;
      const res = await executeDataConnect(query, { vals: candidates });
      if (Array.isArray(res.data?.teamTasks)) {
        const sqlRows = res.data.teamTasks.map(mapper);
        await Promise.all(sqlRows.map((row) => db.collection(collection).doc(String(row.id)).set(row, { merge: true }).catch(() => { })));
        return sqlRows;
      }
    } else if (collection === COLLECTIONS.GST_SUBMISSIONS && field === 'store_id') {
      listKey = 'gstPortalSubmissions';
      mapper = mapGstSubFromSql;
      query = `query Q($storeId: UUID!) { gstPortalSubmissions(where: { storeId: { eq: $storeId } }, orderBy: [{ createdAt: DESC }]) { id storeId gstin returnType fp mode status arn note createdAt } }`;
    }

    if (query && listKey && mapper) {
      const res = await executeDataConnect(query, { [varName]: uuidVal });
      if (Array.isArray(res.data?.[listKey])) {
        let existingMap = new Map();
        try {
          const fsDocs = await Promise.all(
            res.data[listKey].map((r) => db.collection(collection).doc(String(toUUID(r.id) || r.id)).get().catch(() => null))
          );
          fsDocs.forEach((d) => {
            if (d && d.exists) existingMap.set(String(d.id), d.data() || {});
          });
        } catch { }

        const sqlRows = res.data[listKey].map((r) => {
          const mappedRow = mapper(r);
          const extra = existingMap.get(String(mappedRow.id));
          return extra ? { ...extra, ...mappedRow } : mappedRow;
        });
        await Promise.all(sqlRows.map((row) => db.collection(collection).doc(String(row.id)).set(row, { merge: true }).catch(() => { })));
        return sqlRows.sort((a, b) => new Date(b[sortField] || b.created_at || 0) - new Date(a[sortField] || a.created_at || 0));
      }
    }
  } catch (err) {
    console.warn(`[Firebase DataConnect] listByField(${collection}) notice:`, err.message);
  }

  // 2. Fallback to Firestore / persistent disk cache (UUID-normalized match)
  const snap = await db.collection(collection).get();
  const targetNorm = normUuid(value);
  const rows = snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((row) => normUuid(row[field]) === targetNorm || String(row[field]) === String(value));
  return rows.sort((a, b) => new Date(b[sortField] || b.created_at || 0) - new Date(a[sortField] || a.created_at || 0));
}

async function getById(collection, id) {
  if (!id) return null;
  const uuidId = toUUID(id);

  try {
    let query = null;
    let key = null;
    let mapper = null;
    if (collection === COLLECTIONS.PURCHASE_BILLS) {
      key = 'purchaseBill';
      mapper = mapPurchaseFromSql;
      query = `query Q($id: UUID!) { purchaseBill(id: $id) { id storeId ownerId billNo billDate supplierName supplierGstin supplierPhone placeOfSupply placeOfSupplyName isInterState itemsJson subtotal cgstTotal sgstTotal igstTotal gstTotal grandTotal paymentMode paymentStatus notes createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.SELLING_BILLS) {
      key = 'sellingBill';
      mapper = mapSellingFromSql;
      query = `query Q($id: UUID!) { sellingBill(id: $id) { id storeId ownerId orderId customerId invoiceNo invoiceDate customerName customerGstin customerPhone customerAddress supplyType placeOfSupply placeOfSupplyName isInterState itemsJson subtotal cgstTotal sgstTotal igstTotal gstTotal grandTotal paymentMode paymentStatus notes createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.EXPENSES) {
      key = 'expense';
      mapper = mapExpenseFromSql;
      query = `query Q($id: UUID!) { expense(id: $id) { id storeId ownerId title category amount gstAmount expenseDate paymentMode notes createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.ADDRESSES) {
      key = 'customerAddress';
      mapper = mapAddressFromSql;
      query = `query Q($id: UUID!) { customerAddress(id: $id) { id userId label fullName phone addressLine landmark city state pincode latitude longitude isDefault createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.ORDERS) {
      key = 'customerOrder';
      mapper = mapOrderFromSql;
      query = `query Q($id: UUID!) { customerOrder(id: $id) { id orderNo customerId customerName customerPhone deliveryAddress addressId storeId storeName storePhone itemsJson subtotal gstTotal grandTotal paymentMethod notes status cancelReason billId billNo deliveryBoyId deliveryBoyName deliveryBoyPhone riderLat riderLng riderUpdatedAt deliveryLat deliveryLng createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.DELIVERY_BOYS) {
      key = 'deliveryBoy';
      mapper = mapDeliveryBoyFromSql;
      query = `query Q($id: UUID!) { deliveryBoy(id: $id) { id storeId name phone vehicleNo vehicleType isAvailable createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.MEETINGS) {
      key = 'meeting';
      mapper = mapMeetingFromSql;
      query = `query Q($id: UUID!) { meeting(id: $id) { id title organizerId organizerName organizerRole storeId storeName clientId clientName clientEmail clientPhone scheduledDate scheduledTime meetingMode meetingLink agenda status createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.TEAM_MEMBERS) {
      key = 'teamMember';
      mapper = mapTeamMemberFromSql;
      query = `query Q($id: UUID!) { teamMember(id: $id) { id storeId ownerId userId fullName email phone post isActive createdAt updatedAt } }`;
    } else if (collection === COLLECTIONS.TEAM_TASKS) {
      key = 'teamTask';
      mapper = mapTeamTaskFromSql;
      query = `query Q($id: UUID!) { teamTask(id: $id) { id storeId assignedToId assignedToName assignedToPost createdById title description priority dueDate status createdAt updatedAt } }`;
    }

    if (query && key && mapper) {
      const res = await executeDataConnect(query, { id: uuidId });
      if (res.data?.[key]) {
        const mapped = mapper(res.data[key]);
        let merged = mapped;
        try {
          const existingSnap = await db.collection(collection).doc(String(mapped.id)).get();
          if (existingSnap.exists) {
            merged = { ...(existingSnap.data() || {}), ...mapped };
          }
        } catch { }
        await db.collection(collection).doc(String(mapped.id)).set(merged, { merge: true }).catch(() => { });
        return merged;
      }
    }
  } catch (err) {
    console.warn(`[Firebase DataConnect] getById(${collection}) notice:`, err.message);
  }

  const snap = await db.collection(collection).doc(String(id)).get();
  if (snap.exists) return { id: snap.id, ...snap.data() };
  const snapNorm = await db.collection(collection).doc(normUuid(id)).get();
  return snapNorm.exists ? { id: snapNorm.id, ...snapNorm.data() } : null;
}

async function upsertDoc(collection, id, data) {
  const fullDoc = { ...data, id: String(id) };
  await db.collection(collection).doc(String(id)).set(fullDoc, { merge: true });
  await syncDocToSql(collection, fullDoc);
  return fullDoc;
}

async function deleteDocById(collection, id) {
  const uuidId = toUUID(id);
  try {
    let mut = null;
    if (collection === COLLECTIONS.PURCHASE_BILLS) mut = `mutation D($id: UUID!) { purchaseBill_delete(id: $id) }`;
    else if (collection === COLLECTIONS.SELLING_BILLS) mut = `mutation D($id: UUID!) { sellingBill_delete(id: $id) }`;
    else if (collection === COLLECTIONS.EXPENSES) mut = `mutation D($id: UUID!) { expense_delete(id: $id) }`;
    else if (collection === COLLECTIONS.ADDRESSES) mut = `mutation D($id: UUID!) { customerAddress_delete(id: $id) }`;
    else if (collection === COLLECTIONS.DELIVERY_BOYS) mut = `mutation D($id: UUID!) { deliveryBoy_delete(id: $id) }`;
    else if (collection === COLLECTIONS.ORDERS) mut = `mutation D($id: UUID!) { customerOrder_delete(id: $id) }`;
    else if (collection === COLLECTIONS.MEETINGS) mut = `mutation D($id: UUID!) { meeting_delete(id: $id) }`;
    else if (collection === COLLECTIONS.TEAM_MEMBERS) mut = `mutation D($id: UUID!) { teamMember_delete(id: $id) }`;
    else if (collection === COLLECTIONS.TEAM_TASKS) mut = `mutation D($id: UUID!) { teamTask_delete(id: $id) }`;
    if (mut) await executeDataConnect(mut, { id: uuidId });
  } catch (err) {
    console.warn(`[Firebase DataConnect] deleteDocById(${collection}) notice:`, err.message);
  }
  await db.collection(collection).doc(String(id)).delete().catch(() => { });
  await db.collection(collection).doc(toUUID(id)).delete().catch(() => { });
  await db.collection(collection).doc(normUuid(id)).delete().catch(() => { });
}

async function resolveAuthorizedStore(req) {
  const requestedStoreId = req.query.storeId || req.query.store_id || req.body?.store_id || req.body?.storeId;
  let store = null;

  if (requestedStoreId && requestedStoreId !== 'my-store') {
    store = await Store.findById(requestedStoreId);
  }
  if (!store && req.user?.id) {
    store = await Store.findByOwnerId(req.user.id);
  }

  if (!store) return { error: 'Store not found for merchant account', status: 404 };

  const ownerMatch = normUuid(store.owner_id) === normUuid(req.user?.id);
  if (req.user?.role !== 'superadmin' && !ownerMatch) {
    return { error: 'Forbidden: You do not own this store', status: 403 };
  }
  return { store };
}

function generateSeqCode(prefix) {
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const rnd = Math.floor(1000 + Math.random() * 9000);
  return `${prefix}-${ymd}-${rnd}`;
}

async function saveBillRecord({ kind = 'selling', store, ownerId, payload = {}, existingId = null }) {
  const isPurchase = kind === 'purchase';
  const collection = isPurchase ? COLLECTIONS.PURCHASE_BILLS : COLLECTIONS.SELLING_BILLS;
  const sellerStateCode = resolveStateCode(store?.state_code || store?.gstin || store?.state, '24');
  const partyGstin = isPurchase ? (payload.supplier_gstin || '') : (payload.customer_gstin || '');
  const posInput = payload.place_of_supply || (partyGstin.length >= 2 ? partyGstin.slice(0, 2) : sellerStateCode);

  const calc = computeInvoiceItemsAndTotals({
    items: payload.items || [],
    sellerStateCode,
    placeOfSupplyCode: posInput
  });

  const id = existingId || payload.id || uuidv4();
  const nowIso = new Date().toISOString();
  const resolvedOwnerId = store?.owner_id || (ownerId && ownerId !== 'superadmin_parth_root' ? ownerId : null);

  if (isPurchase) {
    const doc = {
      id,
      store_id: String(store.id),
      owner_id: resolvedOwnerId ? String(resolvedOwnerId) : '',
      bill_no: String(payload.bill_no || generateSeqCode('PUR')).trim(),
      bill_date: payload.bill_date || nowIso.slice(0, 10),
      supplier_name: String(payload.supplier_name || 'Supplier').trim(),
      supplier_gstin: String(payload.supplier_gstin || '').trim().toUpperCase(),
      supplier_phone: String(payload.supplier_phone || '').trim(),
      place_of_supply: calc.place_of_supply,
      place_of_supply_name: calc.place_of_supply_name,
      is_inter_state: calc.is_inter_state,
      items: calc.items,
      subtotal: calc.subtotal,
      cgst_total: calc.cgst_total,
      sgst_total: calc.sgst_total,
      igst_total: calc.igst_total,
      gst_total: calc.gst_total,
      grand_total: calc.grand_total,
      payment_mode: payload.payment_mode || 'Bank / UPI',
      payment_status: payload.payment_status || 'paid',
      notes: payload.notes || '',
      created_at: payload.created_at || nowIso,
      updated_at: nowIso
    };
    await upsertDoc(collection, id, doc);
    return doc;
  }

  const prefix = store?.invoice_prefix || 'INV';
  const cleanBuyerGstin = String(payload.customer_gstin || '').trim().toUpperCase();
  const doc = {
    id,
    store_id: String(store.id),
    owner_id: resolvedOwnerId ? String(resolvedOwnerId) : '',
    order_id: payload.order_id || null,
    customer_id: payload.customer_id || null,
    invoice_no: String(payload.invoice_no || generateSeqCode(prefix)).trim(),
    invoice_date: payload.invoice_date || nowIso.slice(0, 10),
    customer_name: String(payload.customer_name || 'Walk-in Customer').trim(),
    customer_gstin: cleanBuyerGstin,
    customer_phone: String(payload.customer_phone || '').trim(),
    customer_address: String(payload.customer_address || '').trim(),
    supply_type: cleanBuyerGstin.length === 15 ? 'B2B' : 'B2CS',
    place_of_supply: calc.place_of_supply,
    place_of_supply_name: calc.place_of_supply_name,
    is_inter_state: calc.is_inter_state,
    items: calc.items,
    subtotal: calc.subtotal,
    cgst_total: calc.cgst_total,
    sgst_total: calc.sgst_total,
    igst_total: calc.igst_total,
    gst_total: calc.gst_total,
    grand_total: calc.grand_total,
    payment_mode: payload.payment_mode || 'Cash / UPI',
    payment_status: payload.payment_status || 'paid',
    notes: payload.notes || '',
    created_at: payload.created_at || nowIso,
    updated_at: nowIso
  };
  await upsertDoc(collection, id, doc);
  return doc;
}

async function saveExpenseRecord({ store, ownerId, payload = {}, existingId = null }) {
  const id = existingId || payload.id || uuidv4();
  const nowIso = new Date().toISOString();
  const resolvedOwnerId = store?.owner_id || (ownerId && ownerId !== 'superadmin_parth_root' ? ownerId : null);
  const doc = {
    id,
    store_id: String(store.id),
    owner_id: resolvedOwnerId ? String(resolvedOwnerId) : '',
    title: String(payload.title || 'Store Expense').trim(),
    category: String(payload.category || 'Utilities & Rent').trim(),
    amount: round2(payload.amount),
    gst_amount: round2(payload.gst_amount || 0),
    expense_date: payload.expense_date || nowIso.slice(0, 10),
    payment_mode: String(payload.payment_mode || 'Cash / UPI').trim(),
    notes: String(payload.notes || '').trim(),
    created_at: payload.created_at || nowIso,
    updated_at: nowIso
  };
  await upsertDoc(COLLECTIONS.EXPENSES, id, doc);
  return doc;
}

async function listAllMeetings() {
  try {
    const query = `query Q { meetings(orderBy: [{ createdAt: DESC }], limit: 200) { id title organizerId organizerName organizerRole storeId storeName clientId clientName clientEmail clientPhone scheduledDate scheduledTime meetingMode meetingLink agenda status createdAt updatedAt } }`;
    const res = await executeDataConnect(query, {});
    if (Array.isArray(res.data?.meetings)) {
      const sqlRows = res.data.meetings.map(mapMeetingFromSql);
      await Promise.all(sqlRows.map((row) => db.collection(COLLECTIONS.MEETINGS).doc(String(row.id)).set(row, { merge: true }).catch(() => { })));
      return sqlRows;
    }
  } catch (err) {
    console.warn('[Firebase DataConnect] listAllMeetings notice:', err.message);
  }
  const snap = await db.collection(COLLECTIONS.MEETINGS).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
}

module.exports = {
  COLLECTIONS,
  normUuid,
  listByField,
  listAllMeetings,
  getById,
  upsertDoc,
  deleteDocById,
  resolveAuthorizedStore,
  generateSeqCode,
  saveBillRecord,
  saveExpenseRecord
};
