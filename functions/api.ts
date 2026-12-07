import { Hono } from "hono";
import { cors } from "hono/cors";
import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
});
attachDatabasePool(pool);

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error("JWT_SECRET environment variable is required");
}

let schemaReadyPromise: Promise<void> | null = null;
function ensureSchema() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
          dept TEXT NOT NULL DEFAULT 'Campus Member',
          created_at DATE NOT NULL DEFAULT CURRENT_DATE
        );
        CREATE TABLE IF NOT EXISTS items (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL CHECK (type IN ('Lost', 'Found')),
          status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Claim Pending', 'Returned')),
          category TEXT NOT NULL,
          name TEXT NOT NULL,
          location TEXT NOT NULL,
          date DATE NOT NULL,
          description TEXT NOT NULL,
          contact TEXT NOT NULL,
          phone TEXT DEFAULT '',
          photo TEXT DEFAULT '',
          is_urgent BOOLEAN NOT NULL DEFAULT FALSE,
          reported_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at DATE NOT NULL DEFAULT CURRENT_DATE
        );
        CREATE TABLE IF NOT EXISTS claims (
          id TEXT PRIMARY KEY,
          item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          user_name TEXT NOT NULL,
          proof TEXT NOT NULL,
          phone TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
          submitted_at DATE NOT NULL DEFAULT CURRENT_DATE,
          UNIQUE (item_id, user_id)
        );
      `);
    })();
  }
  return schemaReadyPromise;
}

function genId(prefix = "lf") {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}_${Date.now().toString(36)}`;
}

function today() {
  return new Date().toISOString().split("T")[0];
}

type JwtUser = {
  id: string;
  email: string;
  role: string;
  name: string;
  dept: string;
};

function signToken(user: JwtUser) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name, dept: user.dept },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function verifyRequestUser(authHeader?: string | null): JwtUser | null {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  try {
    return jwt.verify(authHeader.slice(7), JWT_SECRET) as JwtUser;
  } catch {
    return null;
  }
}

function mapItemRow(row: any) {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    category: row.category,
    name: row.name,
    location: row.location,
    date: row.date instanceof Date ? row.date.toISOString().split("T")[0] : String(row.date).slice(0, 10),
    desc: row.description,
    contact: row.contact,
    phone: row.phone || "",
    photo: row.photo || "",
    isUrgent: Boolean(row.is_urgent),
    reportedBy: row.reported_by,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString().split("T")[0]
        : String(row.created_at).slice(0, 10),
  };
}

function mapClaimRow(row: any) {
  return {
    id: row.id,
    itemId: row.item_id,
    userId: row.user_id,
    userName: row.user_name,
    proof: row.proof,
    phone: row.phone || "",
    status: row.status,
    submittedAt:
      row.submitted_at instanceof Date
        ? row.submitted_at.toISOString().split("T")[0]
        : String(row.submitted_at).slice(0, 10),
  };
}

function mapUserRow(row: any) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    dept: row.dept,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString().split("T")[0]
        : String(row.created_at).slice(0, 10),
  };
}

const app = new Hono();

app.use(
  "*",
  cors({
    origin: "*",
    allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
  })
);

app.use("/api/*", async (_c, next) => {
  await ensureSchema();
  await next();
});

app.get("/", (c) => c.json({ ok: true, service: "campus-lost-and-found-api", database: "neon-postgresql" }));

app.get("/api/health", async (c) => {
  try {
    await pool.query("SELECT 1");
    return c.json({ ok: true, database: "postgresql" });
  } catch (err: any) {
    return c.json({ ok: false, database: "disconnected", error: err.message }, 500);
  }
});

app.post("/api/auth/login", async (c) => {
  try {
    const body = await c.req.json();
    const email = (body.email || "").trim().toLowerCase();
    const password = body.password || "";
    if (!email || !password) return c.json({ error: "Email and password are required" }, 400);

    const { rows } = await pool.query("SELECT * FROM users WHERE LOWER(email) = $1", [email]);
    const userRow = rows[0];
    if (!userRow) return c.json({ error: "Invalid email or password." }, 401);

    const valid = await bcrypt.compare(password, userRow.password_hash);
    if (!valid) return c.json({ error: "Invalid email or password." }, 401);

    const user = mapUserRow(userRow);
    const token = signToken(user);
    return c.json({ user, token });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

app.post("/api/auth/register", async (c) => {
  try {
    const body = await c.req.json();
    const name = (body.name || "").trim();
    const email = (body.email || "").trim().toLowerCase();
    const dept = (body.dept || "Campus Member").trim();
    const password = body.password || "";

    if (!name || !email || password.length < 6) {
      return c.json({ error: "Name, valid email, and password (min 6 chars) are required." }, 400);
    }

    const existing = await pool.query("SELECT id FROM users WHERE LOWER(email) = $1", [email]);
    if (existing.rows.length > 0) {
      return c.json({ error: "An account with this email already exists." }, 409);
    }

    const id = genId("u");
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
    return c.json({ user, token }, 201);
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

app.get("/api/bootstrap", async (c) => {
  try {
    const currentUser = verifyRequestUser(c.req.header("authorization"));

    const { rows: itemRows } = await pool.query("SELECT * FROM items ORDER BY created_at DESC, id DESC");
    const items = itemRows.map(mapItemRow);

    let claims: any[] = [];
    if (currentUser?.role === "admin") {
      const { rows: claimRows } = await pool.query("SELECT * FROM claims ORDER BY submitted_at DESC");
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
      const { rows: claimRows } = await pool.query(
        "SELECT id, item_id, '' AS user_id, '' AS user_name, '' AS proof, '' AS phone, status, submitted_at FROM claims WHERE status = 'Approved'"
      );
      claims = claimRows.map(mapClaimRow);
    }

    let users: any[] = [];
    if (currentUser?.role === "admin") {
      const { rows: userRows } = await pool.query(
        "SELECT id, name, email, role, dept, created_at FROM users ORDER BY created_at DESC"
      );
      users = userRows.map(mapUserRow);
    }

    return c.json({ items, claims, users });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

app.post("/api/items", async (c) => {
  const user = verifyRequestUser(c.req.header("authorization"));
  if (!user) return c.json({ error: "Authentication required" }, 401);

  try {
    const body = await c.req.json();
    const { type, category, name, location, date, desc, contact, phone, photo, isUrgent } = body;
    if (!["Lost", "Found"].includes(type) || !category || !name || !location || !date || !desc || !contact) {
      return c.json({ error: "All required item fields must be filled." }, 400);
    }

    const id = genId("item");
    const createdAt = today();

    const { rows } = await pool.query(
      `INSERT INTO items (id, type, status, category, name, location, date, description, contact, phone, photo, is_urgent, reported_by, created_at)
       VALUES ($1, $2, 'Open', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING *`,
      [
        id,
        type,
        category,
        String(name).trim(),
        String(location).trim(),
        date,
        String(desc).trim(),
        String(contact).trim(),
        String(phone || "").trim(),
        photo || "",
        Boolean(isUrgent),
        user.id,
        createdAt,
      ]
    );

    return c.json({ item: mapItemRow(rows[0]) }, 201);
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

app.patch("/api/items/:id/status", async (c) => {
  const user = verifyRequestUser(c.req.header("authorization"));
  if (!user) return c.json({ error: "Authentication required" }, 401);

  try {
    const { status } = await c.req.json();
    if (!["Open", "Claim Pending", "Returned"].includes(status)) {
      return c.json({ error: "Invalid status" }, 400);
    }

    const itemId = c.req.param("id");
    const { rows: found } = await pool.query("SELECT * FROM items WHERE id = $1", [itemId]);
    if (!found.length) return c.json({ error: "Item not found" }, 404);

    if (user.role !== "admin" && found[0].reported_by !== user.id) {
      return c.json({ error: "Not authorized to update this item" }, 403);
    }

    const { rows } = await pool.query("UPDATE items SET status = $1 WHERE id = $2 RETURNING *", [status, itemId]);
    return c.json({ item: mapItemRow(rows[0]) });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

app.delete("/api/items/:id", async (c) => {
  const user = verifyRequestUser(c.req.header("authorization"));
  if (!user) return c.json({ error: "Authentication required" }, 401);

  try {
    const itemId = c.req.param("id");
    const { rows: found } = await pool.query("SELECT * FROM items WHERE id = $1", [itemId]);
    if (!found.length) return c.json({ error: "Item not found" }, 404);

    if (user.role !== "admin" && found[0].reported_by !== user.id) {
      return c.json({ error: "Not authorized to delete this item" }, 403);
    }

    await pool.query("DELETE FROM items WHERE id = $1", [itemId]);
    return c.json({ deleted: true });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

app.post("/api/claims", async (c) => {
  const user = verifyRequestUser(c.req.header("authorization"));
  if (!user) return c.json({ error: "Authentication required" }, 401);

  const client = await pool.connect();
  try {
    const { itemId, proof, phone } = await c.req.json();
    if (!itemId || !proof || String(proof).trim().length < 15) {
      return c.json({ error: "Item ID and proof of ownership (at least 15 characters) are required." }, 400);
    }

    await client.query("BEGIN");

    const { rows: itemRows } = await client.query("SELECT * FROM items WHERE id = $1", [itemId]);
    if (!itemRows.length) {
      await client.query("ROLLBACK");
      return c.json({ error: "Item not found" }, 404);
    }
    if (itemRows[0].type !== "Found") {
      await client.query("ROLLBACK");
      return c.json({ error: "Claims can only be submitted on Found items." }, 400);
    }
    if (itemRows[0].reported_by === user.id) {
      await client.query("ROLLBACK");
      return c.json({ error: "You cannot claim your own reported item." }, 400);
    }
    if (itemRows[0].status === "Returned") {
      await client.query("ROLLBACK");
      return c.json({ error: "Item has already been returned." }, 400);
    }

    const { rows: dupRows } = await client.query(
      "SELECT id FROM claims WHERE item_id = $1 AND user_id = $2",
      [itemId, user.id]
    );
    if (dupRows.length > 0) {
      await client.query("ROLLBACK");
      return c.json({ error: "You already submitted a claim for this item." }, 409);
    }

    const id = genId("clm");
    const submittedAt = today();
    const { rows: claimRows } = await client.query(
      `INSERT INTO claims (id, item_id, user_id, user_name, proof, phone, status, submitted_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Pending', $7)
       RETURNING *`,
      [id, itemId, user.id, user.name, String(proof).trim(), String(phone || "").trim(), submittedAt]
    );

    await client.query("UPDATE items SET status = 'Claim Pending' WHERE id = $1", [itemId]);
    await client.query("COMMIT");

    return c.json({ claim: mapClaimRow(claimRows[0]) }, 201);
  } catch (err: any) {
    await client.query("ROLLBACK");
    return c.json({ error: err.message }, 500);
  } finally {
    client.release();
  }
});

app.post("/api/claims/:id/approve", async (c) => {
  const user = verifyRequestUser(c.req.header("authorization"));
  if (!user) return c.json({ error: "Authentication required" }, 401);

  const client = await pool.connect();
  try {
    const claimId = c.req.param("id");
    await client.query("BEGIN");

    const { rows: claimRows } = await client.query("SELECT * FROM claims WHERE id = $1", [claimId]);
    if (!claimRows.length) {
      await client.query("ROLLBACK");
      return c.json({ error: "Claim not found" }, 404);
    }

    const claim = claimRows[0];
    const { rows: itemRows } = await client.query("SELECT * FROM items WHERE id = $1", [claim.item_id]);
    if (!itemRows.length) {
      await client.query("ROLLBACK");
      return c.json({ error: "Item not found" }, 404);
    }

    if (user.role !== "admin" && itemRows[0].reported_by !== user.id) {
      await client.query("ROLLBACK");
      return c.json({ error: "Not authorized to approve this claim" }, 403);
    }

    await client.query("UPDATE claims SET status = 'Approved' WHERE id = $1", [claim.id]);
    await client.query(
      "UPDATE claims SET status = 'Rejected' WHERE item_id = $1 AND id <> $2 AND status = 'Pending'",
      [claim.item_id, claim.id]
    );
    await client.query("UPDATE items SET status = 'Returned' WHERE id = $1", [claim.item_id]);

    await client.query("COMMIT");
    return c.json({ approved: true, itemId: claim.item_id });
  } catch (err: any) {
    await client.query("ROLLBACK");
    return c.json({ error: err.message }, 500);
  } finally {
    client.release();
  }
});

app.post("/api/claims/:id/reject", async (c) => {
  const user = verifyRequestUser(c.req.header("authorization"));
  if (!user) return c.json({ error: "Authentication required" }, 401);

  const client = await pool.connect();
  try {
    const claimId = c.req.param("id");
    await client.query("BEGIN");

    const { rows: claimRows } = await client.query("SELECT * FROM claims WHERE id = $1", [claimId]);
    if (!claimRows.length) {
      await client.query("ROLLBACK");
      return c.json({ error: "Claim not found" }, 404);
    }

    const claim = claimRows[0];
    const { rows: itemRows } = await client.query("SELECT * FROM items WHERE id = $1", [claim.item_id]);
    if (!itemRows.length) {
      await client.query("ROLLBACK");
      return c.json({ error: "Item not found" }, 404);
    }

    if (user.role !== "admin" && itemRows[0].reported_by !== user.id) {
      await client.query("ROLLBACK");
      return c.json({ error: "Not authorized to reject this claim" }, 403);
    }

    await client.query("UPDATE claims SET status = 'Rejected' WHERE id = $1", [claim.id]);

    const { rows: pendingRows } = await client.query(
      "SELECT id FROM claims WHERE item_id = $1 AND status = 'Pending'",
      [claim.item_id]
    );
    if (pendingRows.length === 0) {
      await client.query("UPDATE items SET status = 'Open' WHERE id = $1", [claim.item_id]);
    }

    await client.query("COMMIT");
    return c.json({ rejected: true, itemId: claim.item_id });
  } catch (err: any) {
    await client.query("ROLLBACK");
    return c.json({ error: err.message }, 500);
  } finally {
    client.release();
  }
});

export default app;
