const express = require('express');
const router = express.Router();
const { Product, Store } = require('../models');
const { requireAuth, requireRole } = require('../middleware/auth');
const { deleteFromCloudinary } = require('../config/cloudinary');
const { getIO } = require('../socket');

// 1. List Products by Store
router.get('/store/:storeId', async (req, res) => {
  try {
    const includeModerated = req.query.include_moderated === 'true';
    const products = await Product.listByStore(req.params.storeId, { includeModerated });
    return res.json({ success: true, count: products.length, products });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 2. Search Products
router.get('/search', async (req, res) => {
  try {
    const { q = '' } = req.query;
    const products = await Product.search(q);
    return res.json({ success: true, count: products.length, products });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 3. Create Product (Dukandar only)
router.post('/', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    const { store_id, name, description, price, offer_price, category, unit, in_stock, image_url, video_url } = req.body;

    if (!name || price === undefined) {
      return res.status(400).json({ success: false, error: 'Product name and price are required.' });
    }

    // Verify ownership of store
    let targetStoreId = store_id;
    if (!targetStoreId) {
      const myStore = await Store.findByOwnerId(req.user.id);
      if (!myStore) return res.status(400).json({ success: false, error: 'You do not have a registered store.' });
      targetStoreId = myStore.id;
    }

    const product = await Product.create({
      store_id: targetStoreId,
      name,
      description,
      price,
      offer_price,
      category,
      unit,
      in_stock,
      image_url,
      video_url
    });

    try {
      const io = getIO();
      const ev = { storeId: String(targetStoreId), store_id: String(targetStoreId), product };
      io.emit('product_added', ev);
      io.to('radar').emit('product_added', ev);
      io.to(`store:${targetStoreId}`).emit('product_added', ev);
    } catch {}

    return res.status(201).json({ success: true, product });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 4. Update Product
router.put('/:id', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ success: false, error: 'Product not found' });

    // If updating image to a new URL, delete the old Cloudinary asset to prevent duplicates
    const newImage = req.body.image_url || req.body.imageUrl;
    const oldImage = product.image_url || product.imageUrl;
    if (newImage && oldImage && newImage !== oldImage) {
      deleteFromCloudinary(oldImage).catch(() => {});
    }

    const updated = await Product.update(req.params.id, req.body);

    try {
      const io = getIO();
      const sid = String(updated?.store_id || product.store_id || '');
      const ev = { storeId: sid, store_id: sid, product: updated };
      io.emit('product_updated', ev);
      io.to('radar').emit('product_updated', ev);
      if (sid) io.to(`store:${sid}`).emit('product_updated', ev);
    } catch {}

    return res.json({ success: true, product: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 5. Quick Toggle Stock Status (In Stock / Out of Stock)
router.patch('/:id/stock', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ success: false, error: 'Product not found' });

    const nextStock = req.body?.in_stock !== undefined ? Boolean(req.body.in_stock) : !(product.in_stock !== false);
    const updated = await Product.update(req.params.id, { in_stock: nextStock });

    try {
      const io = getIO();
      const sid = String(updated?.store_id || product.store_id || '');
      const ev = { storeId: sid, store_id: sid, product: updated };
      io.emit('product_updated', ev);
      io.to('radar').emit('product_updated', ev);
      if (sid) io.to(`store:${sid}`).emit('product_updated', ev);
    } catch {}

    return res.json({ success: true, product: updated });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// 6. Delete Product
router.delete('/:id', requireAuth, requireRole('dukandar', 'superadmin'), async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (product) {
      const img = product.image_url || product.imageUrl;
      if (img) deleteFromCloudinary(img).catch(() => {});
    }

    const storeId = product?.store_id ? String(product.store_id) : '';
    await Product.delete(req.params.id);

    try {
      const io = getIO();
      const ev = { storeId, store_id: storeId, productId: String(req.params.id), id: String(req.params.id) };
      io.emit('product_deleted', ev);
      io.to('radar').emit('product_deleted', ev);
      if (storeId) io.to(`store:${storeId}`).emit('product_deleted', ev);
    } catch {}

    return res.json({ success: true, message: 'Product deleted' });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

