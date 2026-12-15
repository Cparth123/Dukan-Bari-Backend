const express = require('express');
const router = express.Router();
const { listCategories } = require('../services/categoryService');

// Public: List all active categories for Customer & Partner mobile apps
router.get('/', async (req, res) => {
  try {
    const includeInactive = req.query.include_inactive === 'true';
    const categories = await listCategories({ includeInactive });
    return res.json({ success: true, count: categories.length, categories });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

