/* =============================================
   Campus Lost & Found — Express + PostgreSQL API
   ============================================= */

'use strict';

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
if (fs.existsSync(path.join(__dirname, '.env.local'))) {
  dotenv.config({ path: path.join(__dirname, '.env.local') });
}
dotenv.config({ path: path.join(__dirname, '.env') });
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-campus-lost-and-found-secret';

if (!process.env.DATABASE_URL) {
  console.warn('⚠️  DATABASE_URL is not set in .env. Set DATABASE_URL to your PostgreSQL connection string.');
}

const useSSL =
  process.env.DATABASE_URL &&
  (process.env.DATABASE_URL.includes('sslmode=require') ||
    process.env.DATABASE_URL.includes('neon.tech') ||
    process.env.DATABASE_URL.includes('supabase.co') ||
    process.env.DATABASE_URL.includes('render.com'));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: useSSL ? { rejectUnauthorized: false } : false,
});

app.use(cors());
app.use(express.json({ limit: '8mb' }));
app.use('/src', express.static(path.join(__dirname, 'src')));
app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.use('/public', express.static(path.join(__dirname, 'public')));
app.get('/', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/index.html', (_req, res) => res.sendFile(path.join(__dirname, 'index.html')));

// =============================================
//  HELPERS & AUTH MIDDLEWARE
// =============================================
function genId(prefix = 'lf') {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
}

function today() {
  return new Date().toISOString().split('T')[0];
}

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name, dept: user.dept },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token' });
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

function mapItemRow(row) {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    category: row.category,
    name: row.name,
    location: row.location,
    date: row.date instanceof Date ? row.date.toISOString().split('T')[0] : String(row.date).slice(0, 10),
    desc: row.description,
    contact: row.contact,
    phone: row.phone || '',
    photo: row.photo || '',
    isUrgent: Boolean(row.is_urgent),
    reportedBy: row.reported_by,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString().split('T')[0] : String(row.created_at).slice(0, 10),
  };
}

function mapClaimRow(row) {
  return {
    id: row.id,
    itemId: row.item_id,
    userId: row.user_id,
    userName: row.user_name,
    proof: row.proof,
    phone: row.phone || '',
    status: row.status,
    submittedAt: row.submitted_at instanceof Date ? row.submitted_at.toISOString().split('T')[0] : String(row.submitted_at).slice(0, 10),
  };
}

function mapUserRow(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    dept: row.dept,
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString().split('T')[0] : String(row.created_at).slice(0, 10),
  };
}

// =============================================
//  DATABASE INITIALIZATION & SEEDING
// =============================================
async function initDatabase() {
  if (!process.env.DATABASE_URL) return false;

  const schemaSql = fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8');
  await pool.query(schemaSql);

  const { rows: userCountRows } = await pool.query('SELECT COUNT(*)::int AS count FROM users');
  if (userCountRows[0].count === 0) {
    const adminHash = await bcrypt.hash('admin123', 10);
    const userHash = await bcrypt.hash('pass1234', 10);

    await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role, dept, created_at) VALUES
        ($1, $2, $3, $4, 'admin', 'Admin Block', '2026-10-01'),
        ($5, $6, $7, $8, 'user', 'IT Block', '2026-10-10'),
        ($9, $10, $11, $12, 'user', 'Mechanical Block', '2026-10-11')`,
      [
        'u1', 'Admin (Security / Student Desk)', 'admin@campus.edu', adminHash,
        'u2', 'Campus Student', 'student@campus.edu', userHash,
        'u3', 'Faculty Member', 'faculty@campus.edu', userHash,
      ]
    );
  }

  const { rows: itemCountRows } = await pool.query('SELECT COUNT(*)::int AS count FROM items');
  if (itemCountRows[0].count === 0) {
    const seedItems = [
      ['i1', 'Lost', 'Open', 'Electronics', 'Apple AirPods Pro (White in Matte Case)', 'Central Library – 2nd Floor Study Desk', '2026-11-14', 'Lost AirPods Pro in white charging case. Has a small blue sticker on lid and small scratch near bottom.', 'student@campus.edu', '9876543210', '', false, 'u2', '2026-11-14'],
      ['i2', 'Found', 'Open', 'ID/Cards', 'Exam Hall Ticket & College ID Card', 'IT Block – 2nd Floor Classroom 204', '2026-11-16', 'Found student ID card along with Semester Exam Hall ticket left on desk in IT Block 204.', 'faculty@campus.edu', '9876543211', '', true, 'u3', '2026-11-16'],
      ['i3', 'Found', 'Claim Pending', 'Keys', 'Set of Bike Keys with Blue Keychain', 'Main Canteen – Nescafe Point', '2026-11-15', 'Set of 3 keys found near canteen entrance. Includes an ignition key and a mini locker key.', 'admin@campus.edu', '9876543200', '', true, 'u1', '2026-11-15'],
      ['i4', 'Lost', 'Returned', 'Bags', 'Navy Blue Wildcraft Backpack', 'Mechanical Block – Workshop Hall 2', '2026-11-09', 'Navy blue backpack containing engineering drawing instruments and calculator. Returned successfully to owner!', 'student@campus.edu', '9876543210', '', false, 'u2', '2026-11-09'],
      ['i5', 'Found', 'Open', 'Accessories', 'Casio Vintage Digital Watch (Silver)', 'Sports Ground – Spectator Bench', '2026-11-17', 'Found vintage stainless steel digital watch lying on spectator bench near basketball court.', 'admin@campus.edu', '9876543200', '', false, 'u1', '2026-11-17'],
      ['i6', 'Lost', 'Open', 'Books', 'Calculus & Structural Analysis Textbook', 'Civil Block – Room 102', '2026-11-16', 'Hardcover textbook with handwritten sticky notes on Chapter 4. Has bookmarks inside.', 'student@campus.edu', '9876543210', '', false, 'u2', '2026-11-16'],
      ['i7', 'Found', 'Open', 'Electronics', 'Scientific Calculator fx-991CW', 'New IT Block – Software Lab 3', '2026-11-15', 'Black scientific calculator left on workstation table in Lab 3 after afternoon lab session.', 'admin@campus.edu', '9876543200', '', false, 'u1', '2026-11-15'],
      ['i8', 'Found', 'Open', 'Bags', 'Stainless Steel Water Bottle & Umbrella', 'PU College Block – Ground Floor Lobby', '2026-11-17', 'Grey Milton insulated bottle and black foldable umbrella found near staircase.', 'admin@campus.edu', '9876543200', '', false, 'u1', '2026-11-17'],
      ['i9', 'Found', 'Open', 'Books', 'Principles of Marketing & Financial Management', 'MBA Block – Seminar Hall A', '2026-11-17', 'Management textbook left on front row chair after guest lecture in MBA Block.', 'admin@campus.edu', '9876543200', '', false, 'u1', '2026-11-17'],
      ['i10', 'Lost', 'Open', 'Accessories', 'Leather Cardholder with Metro Pass', 'Admin Block – Main Reception Desk', '2026-11-18', 'Brown leather cardholder with bus pass and smart card dropped while visiting accounts section.', 'student@campus.edu', '9876543210', '', true, 'u2', '2026-11-18'],
    ];

    for (const row of seedItems) {
      await pool.query(
        `INSERT INTO items (id, type, status, category, name, location, date, description, contact, phone, photo, is_urgent, reported_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        row
      );
    }

    await pool.query(
      `INSERT INTO claims (id, item_id, user_id, user_name, proof, phone, status, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Pending', '2026-11-15')`,
      [
        'c1', 'i3', 'u2', 'Campus Student',
        'The ignition key has an engraved silver tag, and there is a small black rubber band wrapped around the ring.',
        '9876543210',
      ]
    );
  }

  return true;
}

// =============================================
//  API ROUTES
// =============================================

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, database: 'postgresql' });
  } catch (err) {
    res.status(500).json({ ok: false, database: 'disconnected', error: err.message });
  }
});

// Auth: Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const email = (req.body.email || '').trim().toLowerCase();
    const password = req.body.password || '';
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });

    const { rows } = await pool.query('SELECT * FROM users WHERE LOWER(email) = $1', [email]);
    const userRow = rows[0];
    if (!userRow) return res.status(401).json({ error: 'Invalid email or password.' });

    const valid = await bcrypt.compare(password, userRow.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid email or password.' });

    const user = mapUserRow(userRow);
    const token = signToken(user);
    res.json({ user, token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Auth: Register
app.post('/api/auth/register', async (req, res) => {
  try {
    const name = (req.body.name || '').trim();
    const email = (req.body.email || '').trim().toLowerCase();
    const dept = (req.body.dept || 'Campus Member').trim();
    const password = req.body.password || '';

    if (!name || !email || password.length < 6) {
      return res.status(400).json({ error: 'Name, valid email, and password (min 6 chars) are required.' });
    }

    const existing = await pool.query('SELECT id FROM users WHERE LOWER(email) = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const id = genId('u');
    const passwordHash = await bcrypt.hash(password, 10);
    const createdAt = today();

    const { rows } = await pool.query(
      `INSERT INTO users (id, name, email, password_hash, role, dept, created_at)
       VALUES ($1, $2, $3, $4, 'user', $5, $6)
       RETURNING id, name, email, role, dept, created_at`,
      [id, name, email, passwordHash, dept, createdAt]
    );

    const user = mapUserRow(rows[0]);
    const token = signToken(user);
    res.status(201).json({ user, token });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Bootstrap all public + role-scoped data
app.get('/api/bootstrap', async (req, res) => {
  try {
    let currentUser = null;
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (token) {
      try {
        currentUser = jwt.verify(token, JWT_SECRET);
      } catch {
        currentUser = null;
      }
    }

    const { rows: itemRows } = await pool.query('SELECT * FROM items ORDER BY created_at DESC, id DESC');
    const items = itemRows.map(mapItemRow);

    let claims = [];
    if (currentUser?.role === 'admin') {
      const { rows: claimRows } = await pool.query('SELECT * FROM claims ORDER BY submitted_at DESC');
      claims = claimRows.map(mapClaimRow);
    } else if (currentUser) {
      const { rows: claimRows } = await pool.query(
        `SELECT c.* FROM claims c
         LEFT JOIN items i ON i.id = c.item_id
         WHERE c.user_id = $1 OR i.reported_by = $1
         ORDER BY c.submitted_at DESC`,
        [currentUser.id]
      );
      claims = claimRows.map(mapClaimRow);
    } else {
      // Only return aggregate approved count publicly via status
      const { rows: claimRows } = await pool.query(
        "SELECT id, item_id, '' AS user_id, '' AS user_name, '' AS proof, '' AS phone, status, submitted_at FROM claims WHERE status = 'Approved'"
      );
      claims = claimRows.map(mapClaimRow);
    }

    let users = [];
    if (currentUser?.role === 'admin') {
      const { rows: userRows } = await pool.query('SELECT id, name, email, role, dept, created_at FROM users ORDER BY created_at DESC');
      users = userRows.map(mapUserRow);
    }

    res.json({ items, claims, users });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Create item report
app.post('/api/items', requireAuth, async (req, res) => {
  try {
    const { type, category, name, location, date, desc, contact, phone, photo, isUrgent } = req.body;
    if (!['Lost', 'Found'].includes(type) || !category || !name || !location || !date || !desc || !contact) {
      return res.status(400).json({ error: 'All required item fields must be filled.' });
    }

    const id = genId('item');
    const createdAt = today();

    const { rows } = await pool.query(
      `INSERT INTO items (id, type, status, category, name, location, date, description, contact, phone, photo, is_urgent, reported_by, created_at)
       VALUES ($1, $2, 'Open', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [id, type, category, name.trim(), location.trim(), date, desc.trim(), contact.trim(), (phone || '').trim(), photo || '', Boolean(isUrgent), req.user.id, createdAt]
    );

    res.status(201).json({ item: mapItemRow(rows[0]) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update item status (owner or admin)
app.patch('/api/items/:id/status', requireAuth, async (req, res) => {
  try {
    const { status } = req.body;
    if (!['Open', 'Claim Pending', 'Returned'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    const { rows: found } = await pool.query('SELECT * FROM items WHERE id = $1', [req.params.id]);
    if (!found.length) return res.status(404).json({ error: 'Item not found' });

    const item = found[0];
    if (req.user.role !== 'admin' && item.reported_by !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized to update this item' });
    }

    const { rows } = await pool.query('UPDATE items SET status = $1 WHERE id = $2 RETURNING *', [status, req.params.id]);
    res.json({ item: mapItemRow(rows[0]) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete item report (owner or admin)
app.delete('/api/items/:id', requireAuth, async (req, res) => {
  try {
    const { rows: found } = await pool.query('SELECT * FROM items WHERE id = $1', [req.params.id]);
    if (!found.length) return res.status(404).json({ error: 'Item not found' });

    if (req.user.role !== 'admin' && found[0].reported_by !== req.user.id) {
      return res.status(403).json({ error: 'Not authorized to delete this item' });
    }

    await pool.query('DELETE FROM items WHERE id = $1', [req.params.id]);
    res.json({ deleted: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Submit a claim
app.post('/api/claims', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    const { itemId, proof, phone } = req.body;
    if (!itemId || !proof || proof.trim().length < 15) {
      return res.status(400).json({ error: 'Item ID and proof of ownership (at least 15 characters) are required.' });
    }

    await client.query('BEGIN');

    const { rows: itemRows } = await client.query('SELECT * FROM items WHERE id = $1', [itemId]);
    if (!itemRows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found' });
    }
    if (itemRows[0].type !== 'Found') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Claims can only be submitted on Found items.' });
    }
    if (itemRows[0].reported_by === req.user.id) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'You cannot claim your own reported item.' });
    }
    if (itemRows[0].status === 'Returned') {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Item has already been returned.' });
    }

    const { rows: dupRows } = await client.query(
      'SELECT id FROM claims WHERE item_id = $1 AND user_id = $2',
      [itemId, req.user.id]
    );
    if (dupRows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'You already submitted a claim for this item.' });
    }

    const id = genId('clm');
    const submittedAt = today();
    const { rows: claimRows } = await client.query(
      `INSERT INTO claims (id, item_id, user_id, user_name, proof, phone, status, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Pending', $7)
       RETURNING *`,
      [id, itemId, req.user.id, req.user.name, proof.trim(), (phone || '').trim(), submittedAt]
    );

    await client.query("UPDATE items SET status = 'Claim Pending' WHERE id = $1", [itemId]);
    await client.query('COMMIT');

    res.status(201).json({ claim: mapClaimRow(claimRows[0]) });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Approve a claim (item owner or admin)
app.post('/api/claims/:id/approve', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: claimRows } = await client.query('SELECT * FROM claims WHERE id = $1', [req.params.id]);
    if (!claimRows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Claim not found' });
    }

    const claim = claimRows[0];
    const { rows: itemRows } = await client.query('SELECT * FROM items WHERE id = $1', [claim.item_id]);
    if (!itemRows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found' });
    }

    if (req.user.role !== 'admin' && itemRows[0].reported_by !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Not authorized to approve this claim' });
    }

    await client.query("UPDATE claims SET status = 'Approved' WHERE id = $1", [claim.id]);
    await client.query("UPDATE claims SET status = 'Rejected' WHERE item_id = $1 AND id <> $2 AND status = 'Pending'", [claim.item_id, claim.id]);
    await client.query("UPDATE items SET status = 'Returned' WHERE id = $1", [claim.item_id]);

    await client.query('COMMIT');
    res.json({ approved: true, itemId: claim.item_id });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Reject a claim (item owner or admin)
app.post('/api/claims/:id/reject', requireAuth, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const { rows: claimRows } = await client.query('SELECT * FROM claims WHERE id = $1', [req.params.id]);
    if (!claimRows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Claim not found' });
    }

    const claim = claimRows[0];
    const { rows: itemRows } = await client.query('SELECT * FROM items WHERE id = $1', [claim.item_id]);
    if (!itemRows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Item not found' });
    }

    if (req.user.role !== 'admin' && itemRows[0].reported_by !== req.user.id) {
      await client.query('ROLLBACK');
      return res.status(403).json({ error: 'Not authorized to reject this claim' });
    }

    await client.query("UPDATE claims SET status = 'Rejected' WHERE id = $1", [claim.id]);

    const { rows: pendingRows } = await client.query(
      "SELECT id FROM claims WHERE item_id = $1 AND status = 'Pending'",
      [claim.item_id]
    );
    if (pendingRows.length === 0) {
      await client.query("UPDATE items SET status = 'Open' WHERE id = $1", [claim.item_id]);
    }

    await client.query('COMMIT');
    res.json({ rejected: true, itemId: claim.item_id });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// Start server
initDatabase()
  .then((connected) => {
    app.listen(PORT, () => {
      console.log(`🚀 Campus Lost & Found server running at http://localhost:${PORT}`);
      console.log(`🐘 PostgreSQL status: ${connected ? 'CONNECTED & READY' : 'NOT CONFIGURED (set DATABASE_URL in .env)'}`);
    });
  })
  .catch((err) => {
    console.error('❌ Failed to initialize PostgreSQL database:', err.message);
    process.exit(1);
  });
