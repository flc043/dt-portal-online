/**
 * 雙引擎資料庫轉接層（SQLite / PostgreSQL 統一非同步介面）(server/db-adapter.mjs)
 *
 * 【這支檔案在做什麼】
 * - 讓上層 API（server/routes.mjs）只需撰寫一份標準 `?` 參數化 SQL，
 *   即可無縫執行在 Node.js 內建 SQLite（預設）或公司內網 PostgreSQL（設定 DATABASE_URL 時自動啟用）。
 * - 統一提供 5 個非同步方法：get / all / run / exec / transaction / close。
 */

/**
 * 將 SQLite 風格的 `?` 佔位符安全轉換為 PostgreSQL 的 `$1, $2, ...`
 * 會自動跳過單引號字串常數（'...'）內的問號，避免誤替換。
 */
export function translateSqlToPostgres(sql) {
  let out = '';
  let idx = 1;
  let inSingleQuote = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inSingleQuote) {
      out += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          out += "'";
          i++;
        } else {
          inSingleQuote = false;
        }
      }
    } else if (ch === "'") {
      inSingleQuote = true;
      out += ch;
    } else if (ch === '?') {
      out += `$${idx++}`;
    } else {
      out += ch;
    }
  }
  return out;
}

/** 建立 SQLite 非同步轉接器（封裝 Node.js 22+ 內建 DatabaseSync） */
export function createSqliteAdapter(sqliteDb) {
  const adapter = {
    dialect: 'sqlite',
    raw: sqliteDb,
    async get(sql, params = []) {
      return sqliteDb.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return sqliteDb.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      return sqliteDb.prepare(sql).run(...params);
    },
    async exec(sql) {
      return sqliteDb.exec(sql);
    },
    async transaction(fn) {
      sqliteDb.exec('BEGIN;');
      try {
        const result = await fn(adapter);
        sqliteDb.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          sqliteDb.exec('ROLLBACK;');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
    async close() {
      sqliteDb.close();
    },
  };
  return adapter;
}

/** 建立 PostgreSQL 非同步轉接器（僅於啟用 DATABASE_URL 時動態載入 pg 驅動） */
export async function createPostgresAdapter(databaseUrl, { ssl = false, poolInstance = null } = {}) {
  let pool = poolInstance;
  if (!pool) {
    let pgMod;
    try {
      pgMod = await import('pg');
    } catch {
      throw new Error('找不到 PostgreSQL 驅動套件 pg，請執行 npm install 或使用內含 node_modules 的完整打包檔');
    }
    const Pool = pgMod.Pool || pgMod.default?.Pool;
    pool = new Pool({
      connectionString: databaseUrl,
      ssl: ssl ? { rejectUnauthorized: false } : false,
      max: 10,
      idleTimeoutMillis: 30000,
    });
  }

  const wrapQueryable = (q) => ({
    dialect: 'postgres',
    async get(sql, params = []) {
      const res = await q.query(translateSqlToPostgres(sql), params);
      return res.rows[0];
    },
    async all(sql, params = []) {
      const res = await q.query(translateSqlToPostgres(sql), params);
      return res.rows;
    },
    async run(sql, params = []) {
      return await q.query(translateSqlToPostgres(sql), params);
    },
    async exec(sql) {
      return await q.query(sql);
    },
  });

  const base = wrapQueryable(pool);
  return {
    ...base,
    raw: pool,
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const tx = wrapQueryable(client);
        const result = await fn(tx);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}
