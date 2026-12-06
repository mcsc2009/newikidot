import { Hono } from 'hono';
import { db, all, one, run } from '../lib/db.js';
import {
  hashPassword,
  verifyPassword,
  createSession,
  destroySession,
  validateUsername,
  validatePassword,
  MAX_PASSWORD_LENGTH,
} from '../lib/auth.js';
import {
  generateSecret,
  generateSetupCode,
  generateRecoveryCodes,
  hashSetupCode,
  hashRecoveryCode,
  normalizeRecoveryCode,
  verifyTotp,
} from '../lib/totp.js';
import { authView } from '../views/auth.js';
import { setupView } from '../views/setup.js';
import { accountView } from '../views/account.js';

const auth = new Hono();

const str = (value) => (typeof value === 'string' ? value : '');
const SETUP_TTL_MINUTES = Math.max(5, Number(process.env.SETUP_TTL_MINUTES || 1440));
const MAX_FAILED_LOGINS = 10;
const LOCK_MINUTES = 5;

const placeholderEmail = (username) => `${username.toLowerCase()}@users.newikidot.invalid`;

async function nowText() {
  const row = await one("SELECT datetime('now') AS now");
  return row?.now ?? '';
}

async function replaceRecoveryCodes(userId, username) {
  await run('DELETE FROM recovery_codes WHERE user_id = ?', [userId]);
  const codes = generateRecoveryCodes();
  for (const code of codes) {
    await run('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)', [
      userId,
      hashRecoveryCode(username, code),
    ]);
  }
  return codes;
}

async function provisionTotp(user) {
  const secret = generateSecret();
  const setupCode = generateSetupCode();
  await run(
    `UPDATE users
        SET totp_secret = ?, setup_code_hash = ?, setup_expires_at = datetime('now', ?),
            totp_last_step = 0
      WHERE id = ?`,
    [secret, hashSetupCode(user.username, setupCode), `+${SETUP_TTL_MINUTES} minutes`, user.id]
  );
  const recoveryCodes = await replaceRecoveryCodes(user.id, user.username);
  return { secret, setupCode, recoveryCodes };
}

async function recordFailure(user) {
  const failed = Number(user.failed_logins ?? 0) + 1;
  if (failed >= MAX_FAILED_LOGINS) {
    await run(
      "UPDATE users SET failed_logins = ?, locked_until = datetime('now', ?) WHERE id = ?",
      [failed, `+${LOCK_MINUTES} minutes`, user.id]
    );
  } else {
    await run('UPDATE users SET failed_logins = ? WHERE id = ?', [failed, user.id]);
  }
}

auth.get('/login', (c) => {
  if (c.get('user')) return c.redirect('/', 302);
  return c.html(authView({ user: null, mode: 'login' }));
});

auth.get('/register', (c) => {
  if (c.get('user')) return c.redirect('/', 302);
  return c.html(authView({ user: null, mode: 'register' }));
});

auth.get('/setup', (c) => {
  if (c.get('user')) return c.redirect('/', 302);
  return c.html(setupView({ user: null }));
});

auth.post('/api/auth/register', async (c) => {
  const body = await c.req.parseBody();
  const username = str(body.username).trim();
  const password = str(body.password);

  const error = validateUsername(username) || validatePassword(password);
  if (error) {
    return c.html(authView({ user: null, mode: 'register', error, values: { username } }), 400);
  }

  const passwordHash = await hashPassword(password);

  if (await one('SELECT id FROM users WHERE username = ?', [username])) {
    return c.html(
      authView({
        user: null,
        mode: 'register',
        error: '注册失败，请更换用户名或稍后再试',
        values: { username },
      }),
      400
    );
  }

  const secret = generateSecret();
  const setupCode = generateSetupCode();
  const recoveryCodes = generateRecoveryCodes();

  try {
    const result = await run(
      `INSERT INTO users (username, email, password_hash, totp_secret, setup_code_hash, setup_expires_at)
       VALUES (?, ?, ?, ?, ?, datetime('now', ?))`,
      [
        username,
        placeholderEmail(username),
        passwordHash,
        secret,
        hashSetupCode(username, setupCode),
        `+${SETUP_TTL_MINUTES} minutes`,
      ]
    );
    const userId = Number(result.lastInsertRowid);
    const placeholders = recoveryCodes.map(() => '(?, ?)').join(', ');
    await run(
      `INSERT INTO recovery_codes (user_id, code_hash) VALUES ${placeholders}`,
      recoveryCodes.flatMap((code) => [userId, hashRecoveryCode(username, code)])
    );

    return c.html(
      setupView({
        user: null,
        username,
        secret,
        setupCode,
        recoveryCodes,
        fresh: true,
        message: '账号已创建。现在把密钥添加到验证器 App，之后用「用户名 + 密码 + 动态码」登录。',
      })
    );
  } catch (err) {
    console.error('register failed:', err);
    return c.html(
      authView({
        user: null,
        mode: 'register',
        error: '注册失败，请稍后再试',
        values: { username },
      }),
      500
    );
  }
});

auth.post('/api/auth/setup', async (c) => {
  const body = await c.req.parseBody();
  const username = str(body.username).trim();
  const code = str(body.code).trim();

  const fail = () =>
    c.html(
      setupView({
        user: null,
        error: '种子码无效或已过期',
        values: { username },
      }),
      400
    );

  if (!username || !code) return fail();

  const user = await one('SELECT * FROM users WHERE username = ? COLLATE NOCASE', [username]);
  if (!user || !user.totp_secret || !user.setup_code_hash || !user.setup_expires_at) {
    return fail();
  }
  if (user.setup_expires_at <= (await nowText())) return fail();
  if (hashSetupCode(user.username, code) !== user.setup_code_hash) return fail();

  return c.html(
    setupView({
      user: null,
      username: user.username,
      secret: user.totp_secret,
      retrieved: true,
      message: '密钥如下。添加完成后到登录页使用动态码登录；首次登录成功后种子码自动失效。',
    })
  );
});

auth.post('/api/auth/login', async (c) => {
  const body = await c.req.parseBody();
  const username = str(body.username).trim();
  const password = str(body.password);
  const code = str(body.code).trim();

  const user = username
    ? await one('SELECT * FROM users WHERE username = ? COLLATE NOCASE', [username])
    : null;

  const loginError = (error, status = 401) =>
    c.html(authView({ user: null, mode: 'login', error, values: { username } }), status);

  if (!user) return loginError('用户名、密码或动态码不正确');

  const now = await nowText();
  if (user.locked_until && user.locked_until > now) {
    return loginError(`尝试次数过多，请 ${LOCK_MINUTES} 分钟后再试`, 429);
  }

  if (password.length > MAX_PASSWORD_LENGTH) {
    await recordFailure(user);
    return loginError('用户名、密码或动态码不正确');
  }

  if (!(await verifyPassword(password, user.password_hash))) {
    await recordFailure(user);
    return loginError('用户名、密码或动态码不正确');
  }

  // 老账号或未完成绑定的账号：先补一套密钥。
  if (!user.totp_secret) {
    const provisioned = await provisionTotp(user);
    return c.html(
      setupView({
        user: null,
        username: user.username,
        secret: provisioned.secret,
        setupCode: provisioned.setupCode,
        recoveryCodes: provisioned.recoveryCodes,
        fresh: true,
        message: '这个账号还没有绑定验证器。请先添加下面的密钥，再用动态码登录。',
      })
    );
  }

  let acceptedStep = null;
  let usedRecovery = false;

  if (/^\d{6}$/.test(code)) {
    acceptedStep = verifyTotp(user.totp_secret, code, {
      lastStep: Number(user.totp_last_step ?? 0),
    });
  } else if (normalizeRecoveryCode(code).length === 10) {
    const row = await one(
      `SELECT id FROM recovery_codes
        WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`,
      [user.id, hashRecoveryCode(user.username, code)]
    );
    if (row) {
      await run("UPDATE recovery_codes SET used_at = datetime('now') WHERE id = ?", [row.id]);
      usedRecovery = true;
    }
  }

  if (!usedRecovery && acceptedStep === null) {
    await recordFailure(user);
    return loginError('用户名、密码或动态码不正确');
  }

  await run(
    `UPDATE users
        SET totp_last_step = ?, setup_code_hash = NULL, setup_expires_at = NULL,
            failed_logins = 0, locked_until = NULL
      WHERE id = ?`,
    [usedRecovery ? Number(user.totp_last_step ?? 0) : acceptedStep, user.id]
  );
  await createSession(c, user.id);
  return c.redirect('/', 303);
});

// 只把「唯一管理员」视为注销障碍；普通成员身份会在注销时自动移除。
async function accountBlocks(user) {
  const owned = await all(
    'SELECT id, slug, display_name FROM sites WHERE owner_id = ? ORDER BY slug',
    [user.id]
  );
  const blocks = [];
  for (const site of owned) {
    const admin = await one(
      `SELECT user_id FROM site_members
        WHERE site_id = ? AND role = 'admin' AND user_id != ?
        ORDER BY created_at, user_id LIMIT 1`,
      [site.id, user.id]
    );
    if (!admin) blocks.push(site);
  }
  return blocks;
}

auth.get('/account', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  return c.html(accountView({ user, blocks: await accountBlocks(user) }));
});

auth.post('/api/account/delete', async (c) => {
  const user = c.get('user');
  if (!user) return c.redirect('/login', 303);

  const body = await c.req.parseBody();
  const password = str(body.password);
  const code = str(body.code).trim();
  const confirm = str(body.confirm).trim();

  const blocks = await accountBlocks(user);
  const fail = (error, status = 400) => c.html(accountView({ user, blocks, error }), status);

  if (confirm !== user.username) return fail('确认用户名不匹配');
  if (blocks.length > 0) {
    return fail(
      `你还是这些维基唯一的管理员：${blocks
        .map((site) => site.slug)
        .join('、')}。请先在成员里添加另一位管理员，或删除该维基。`
    );
  }

  const full = await one('SELECT * FROM users WHERE id = ?', [user.id]);
  if (
    !full ||
    password.length > MAX_PASSWORD_LENGTH ||
    !(await verifyPassword(password, full.password_hash))
  ) {
    return fail('密码或动态码不正确');
  }

  if (full.totp_secret) {
    let accepted = /^\d{6}$/.test(code)
      ? verifyTotp(full.totp_secret, code, { lastStep: Number(full.totp_last_step ?? 0) })
      : null;

    if (accepted === null && normalizeRecoveryCode(code).length === 10) {
      const row = await one(
        `SELECT id FROM recovery_codes
          WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`,
        [full.id, hashRecoveryCode(full.username, code)]
      );
      if (row) accepted = 0;
    }

    if (accepted === null) {
      return fail('动态码不正确或已使用，请等下一个码再试');
    }
  }

  // 名下维基已有其他管理员：把站长转交给其中最早加入的一位，再删账号。
  const owned = await all('SELECT id FROM sites WHERE owner_id = ?', [user.id]);
  const statements = [];
  for (const site of owned) {
    const admin = await one(
      `SELECT user_id FROM site_members
        WHERE site_id = ? AND role = 'admin' AND user_id != ?
        ORDER BY created_at, user_id LIMIT 1`,
      [site.id, user.id]
    );
    if (!admin) continue;
    statements.push({ sql: 'UPDATE sites SET owner_id = ? WHERE id = ?', args: [admin.user_id, site.id] });
    statements.push({
      sql: 'DELETE FROM site_members WHERE site_id = ? AND user_id = ?',
      args: [site.id, admin.user_id],
    });
  }
  statements.push(
    { sql: 'DELETE FROM join_requests WHERE user_id = ?', args: [user.id] },
    { sql: 'UPDATE join_requests SET reviewed_by = NULL WHERE reviewed_by = ?', args: [user.id] },
    { sql: 'UPDATE site_activity SET user_id = NULL WHERE user_id = ?', args: [user.id] },
    {
      sql: `UPDATE forum_threads
               SET created_by = (SELECT owner_id FROM sites WHERE id = forum_threads.site_id)
             WHERE created_by = ?`,
      args: [user.id],
    },
    {
      sql: `UPDATE forum_threads
               SET post_count = (SELECT COUNT(*) FROM forum_posts
                                  WHERE thread_id = forum_threads.id AND deleted_at IS NULL),
                   last_post_at = (SELECT created_at FROM forum_posts
                                    WHERE thread_id = forum_threads.id AND deleted_at IS NULL
                                    ORDER BY id DESC LIMIT 1),
                   last_post_by = (SELECT user_id FROM forum_posts
                                    WHERE thread_id = forum_threads.id AND deleted_at IS NULL
                                    ORDER BY id DESC LIMIT 1)
             WHERE id IN (SELECT thread_id FROM forum_posts WHERE user_id = ?)`,
      args: [user.id],
    },
    { sql: 'UPDATE forum_posts SET user_id = NULL WHERE user_id = ?', args: [user.id] },
    { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [user.id] },
    { sql: 'DELETE FROM recovery_codes WHERE user_id = ?', args: [user.id] },
    { sql: 'DELETE FROM site_members WHERE user_id = ?', args: [user.id] },
    { sql: 'DELETE FROM users WHERE id = ?', args: [user.id] }
  );

  await db.batch(statements, 'write');

  await destroySession(c);
  return c.redirect('/', 303);
});

auth.post('/api/auth/logout', async (c) => {
  await destroySession(c);
  return c.redirect('/', 303);
});

export default auth;
