// Netlify Function — router CRUD para el admin panel
// Todas las rutas admin pasan por aquí vía redirect en netlify.toml:
//   /admin-api/* → /.netlify/functions/admin-api/:splat
//
// JWT verificado en cada request. Sin dependencias externas.

const { neon } = require('@neondatabase/serverless');
const crypto = require('crypto');
const { UTApi } = require('uploadthing/server');
const { normalizeCode } = require('./lib/promo');
const { sendEmail } = require('./emails');
const {
  seguimientoEnvioHTML,
  seguimientoEnvioSubject,
  seguimientoEnvioText,
  blueTrackingUrl,
} = require('./emails/templates/seguimiento-envio');

// ── JWT verify (inline) ────────────────────────────────────────────────────────
function verifyJWT(token, secret) {
  const parts = (token || '').replace('Bearer ', '').split('.');
  if (parts.length !== 3) throw new Error('Token malformado');
  const [header, body, sig] = parts;
  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64url');
  if (expected !== sig) throw new Error('Firma inválida');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (payload.exp < Math.floor(Date.now() / 1000)) throw new Error('Token expirado');
  return payload;
}

// ── Helpers ────────────────────────────────────────────────────────────────────
const json = (statusCode, data) => ({
  statusCode,
  headers: {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  },
  body: JSON.stringify(data),
});

const parsePath = (rawPath) => {
  // En prod (redirect netlify.toml): /admin-api/products
  // En dev  (proxy Vite):           /.netlify/functions/admin-api/products
  const parts = rawPath
    .replace(/^\/\.netlify\/functions\/admin-api\/?/, '')
    .replace(/^\/admin-api\/?/, '')
    .split('/')
    .filter(Boolean);
  return { resource: parts[0] || '', id: parts[1] || null };
};

// Valida product_type — solo valores conocidos (incremento: no toca productos actuales).
const sanitizeProductType = (value) =>
  ['standard', 'bundle', 'addon'].includes(value) ? value : 'standard';

// Valida shipping_tier — solo valores conocidos (xs|s|m|l), default 'xs'.
const sanitizeShippingTier = (value) =>
  ['xs', 's', 'm', 'l'].includes(value) ? value : 'xs';

// Entero positivo opcional → null si vacío/inválido (usado por bundle_unit_price).
const sanitizeNullableInt = (value) => {
  const n = parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// bundle_sizes llega como textarea o array. Normaliza a JSON '[3,4,6]' (null si vacío).
const sanitizeSizes = (value) => {
  if (Array.isArray(value)) {
    const nums = value.map((v) => parseInt(v, 10)).filter((n) => Number.isInteger(n) && n > 0);
    return nums.length > 0 ? JSON.stringify([...new Set(nums)].sort((a, b) => a - b)) : null;
  }
  const raw = Array.isArray(value) ? value.join(',') : String(value || '');
  const nums = raw
    .split(/[,\s]+/)
    .map((v) => parseInt(v, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
  return nums.length > 0 ? JSON.stringify([...new Set(nums)].sort((a, b) => a - b)) : null;
};

// bundle_item_ids llega como array de ids (o string). Normaliza a JSON de ids
// únicos (null si vacío). Cada id es texto (prod_..., sticker-..., etc.).
const sanitizeItemIds = (value) => {
  if (Array.isArray(value)) {
    const ids = value.map((v) => String(v).trim()).filter(Boolean);
    return ids.length > 0 ? JSON.stringify([...new Set(ids)].sort()) : null;
  }
  const raw = String(value || '');
  const ids = raw
    .split(/[,\s]+/)
    .map((v) => v.trim())
    .filter(Boolean);
  return ids.length > 0 ? JSON.stringify([...new Set(ids)].sort()) : null;
};

// Valida discount_type de un código de descuento — solo valores conocidos.
const sanitizeDiscountType = (value) =>
  ['percent', 'fixed', 'shipping'].includes(value) ? value : null;

// Convierte ''/undefined a null; dejando el valor tal cual si es una fecha válida.
const sanitizeOptionalDate = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : value;
};

// ── Handlers por recurso ───────────────────────────────────────────────────────

const handlers = {
  // ── products ──────────────────────────────────────────────────────────────
  products: {
    async GET({ id, qs, sql }) {
      if (id) {
        const [row] = await sql`
          SELECT p.*,
            (SELECT pi.url FROM product_images pi
             WHERE pi.product_id = p.id AND pi.is_cover = true LIMIT 1) AS cover_url,
            (SELECT COUNT(*)::int FROM product_images pi WHERE pi.product_id = p.id) AS image_count
          FROM products p WHERE p.id = ${id}
        `;
        return row ? json(200, { data: row }) : json(404, { error: 'Producto no encontrado' });
      }

      const page = Math.max(1, parseInt(qs.page || '1', 10));
      const pageSize = Math.min(50, parseInt(qs.pageSize || '20', 10));
      const offset = (page - 1) * pageSize;
      const search = qs.search ? `%${qs.search}%` : null;
      const onSale = qs.on_sale === 'true' ? true : qs.on_sale === 'false' ? false : null;
      const presaleF = qs.presale === 'true' ? true : qs.presale === 'false' ? false : null;
      const visibleF = qs.visible === 'true' ? true : qs.visible === 'false' ? false : null;
      const lowStock = qs.low_stock === 'true';
      const archived = qs.archived === 'true';
      const selectableInBundles =
        qs.selectable_in_bundles === 'true' ? true : qs.selectable_in_bundles === 'false' ? false : null;

      const rows = await sql`
        SELECT p.id, p.name, p.category, p.price, p.sale_price,
               p.visible, p.available, p.stock, p.on_sale, p.presale, p.archived, p.created_time,
               p.product_type, p.selectable_in_bundles,
               p.bundle_unit_price, p.bundle_sizes, p.bundle_allow_surprise, p.bundle_item_ids,
               p.shipping_enabled, p.shipping_tier,
               (SELECT pi.url FROM product_images pi
                WHERE pi.product_id = p.id AND pi.is_cover = true LIMIT 1) AS cover_url
        FROM products p
        WHERE p.archived = ${archived}
          ${search !== null ? sql`AND p.name ILIKE ${search}` : sql``}
          ${onSale !== null ? sql`AND p.on_sale = ${onSale}` : sql``}
          ${presaleF !== null ? sql`AND p.presale = ${presaleF}` : sql``}
          ${visibleF !== null ? sql`AND p.visible = ${visibleF}` : sql``}
          ${selectableInBundles !== null ? sql`AND p.selectable_in_bundles = ${selectableInBundles}` : sql``}
          ${lowStock ? sql`AND p.stock < 5` : sql``}
        ORDER BY p.created_time DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `;
      const [{ total }] = await sql`
        SELECT COUNT(*)::int AS total FROM products p
        WHERE p.archived = ${archived}
          ${search !== null ? sql`AND p.name ILIKE ${search}` : sql``}
          ${onSale !== null ? sql`AND p.on_sale = ${onSale}` : sql``}
          ${presaleF !== null ? sql`AND p.presale = ${presaleF}` : sql``}
          ${visibleF !== null ? sql`AND p.visible = ${visibleF}` : sql``}
          ${selectableInBundles !== null ? sql`AND p.selectable_in_bundles = ${selectableInBundles}` : sql``}
          ${lowStock ? sql`AND p.stock < 5` : sql``}
      `;
      return json(200, { data: rows, total, page, pageSize });
    },

    async POST({ body, sql }) {
      const {
        name,
        description,
        long_description,
        category,
        price,
        sale_price,
        visible,
        available,
        stock,
        on_sale,
        product_type,
        selectable_in_bundles,
        bundle_unit_price,
        bundle_sizes,
        bundle_allow_surprise,
        bundle_item_ids,
        shipping_enabled,
        shipping_tier,
      } = body;
      if (!name || price === undefined || price === null)
        return json(400, { error: 'Nombre y precio son requeridos' });

      // Generar ID único en formato legible (mismo estilo que los existentes)
      const id = `prod_${crypto.randomBytes(5).toString('hex')}`;

      // presale y on_sale son mutuamente excluyentes: gana presale.
      const presale = body.presale === true;
      const isOnSale = presale ? false : on_sale === true;

      const [created] = await sql`
        INSERT INTO products
          (id, name, description, long_description, category, price, sale_price,
           visible, available, stock, on_sale, presale,
           product_type, selectable_in_bundles,
           bundle_unit_price, bundle_sizes, bundle_allow_surprise, bundle_item_ids,
           shipping_enabled, shipping_tier)
        VALUES (
          ${id},
          ${name},
          ${description ?? ''},
          ${long_description ?? null},
          ${category ?? ''},
          ${price},
          ${sale_price ?? null},
          ${visible ?? true},
          ${available ?? true},
          ${stock ?? 0},
          ${isOnSale},
          ${presale},
          ${sanitizeProductType(product_type)},
          ${!!selectable_in_bundles},
          ${sanitizeNullableInt(bundle_unit_price)},
          ${sanitizeSizes(bundle_sizes)},
          ${bundle_allow_surprise !== false},
          ${sanitizeItemIds(bundle_item_ids)},
          ${shipping_enabled !== false},
          ${sanitizeShippingTier(shipping_tier)}
        )
        RETURNING *
      `;
      return json(201, { data: created });
    },

    async PUT({ id, body, sql }) {
      if (!id) return json(400, { error: 'ID requerido' });
      const {
        name,
        description,
        long_description,
        category,
        price,
        sale_price,
        visible,
        available,
        stock,
        on_sale,
        presale,
        archived,
        product_type,
        selectable_in_bundles,
        bundle_unit_price,
        bundle_sizes,
        bundle_allow_surprise,
        bundle_item_ids,
        shipping_enabled,
        shipping_tier,
      } = body;

      // presale y on_sale son mutuamente excluyentes: gana presale.
      // Se calculan en JS (mismo criterio que POST) para evitar el CASE en SQL.
      const hasOnSale = on_sale !== undefined;
      const hasPresale = presale !== undefined;
      const nextPresale = hasPresale ? presale === true : undefined;
      const nextOnSale =
        hasOnSale || hasPresale ? (nextPresale ? false : on_sale === true) : undefined;

      const [updated] = await sql`
        UPDATE products SET
          name             = COALESCE(${name ?? null}, name),
          description      = COALESCE(${description ?? null}, description),
          long_description = ${long_description ?? null},
          category         = COALESCE(${category ?? null}, category),
          price            = COALESCE(${price ?? null}, price),
          sale_price       = ${sale_price ?? null},
          visible          = COALESCE(${visible ?? null}, visible),
          available        = COALESCE(${available ?? null}, available),
          stock            = COALESCE(${stock ?? null}, stock),
          on_sale          = COALESCE(${nextOnSale ?? null}, on_sale),
          presale          = COALESCE(${nextPresale ?? null}, presale),
          archived         = COALESCE(${archived ?? null}, archived),
          product_type          = COALESCE(${product_type !== undefined ? sanitizeProductType(product_type) : null}, product_type),
          selectable_in_bundles = COALESCE(${selectable_in_bundles !== undefined ? !!selectable_in_bundles : null}, selectable_in_bundles),
          bundle_unit_price     = COALESCE(${bundle_unit_price === undefined ? null : sanitizeNullableInt(bundle_unit_price)}, bundle_unit_price),
          bundle_sizes          = COALESCE(${bundle_sizes === undefined ? null : sanitizeSizes(bundle_sizes)}, bundle_sizes),
          bundle_allow_surprise = COALESCE(${bundle_allow_surprise !== undefined ? bundle_allow_surprise !== false : null}, bundle_allow_surprise),
          bundle_item_ids       = COALESCE(${bundle_item_ids === undefined ? null : sanitizeItemIds(bundle_item_ids)}, bundle_item_ids),
          shipping_enabled      = COALESCE(${shipping_enabled !== undefined ? shipping_enabled !== false : null}, shipping_enabled),
          shipping_tier         = COALESCE(${shipping_tier !== undefined ? sanitizeShippingTier(shipping_tier) : null}, shipping_tier)
        WHERE id = ${id}
        RETURNING *
      `;
      return updated
        ? json(200, { data: updated })
        : json(404, { error: 'Producto no encontrado' });
    },
  },

  // ── categories ────────────────────────────────────────────────────────────
  // Solo lectura: las categorías son un valor libre en products.category, no
  // una tabla propia. Este endpoint junta los valores únicos ya usados para
  // poblar el select del admin (en vez de re-tipear categorías existentes).
  categories: {
    async GET({ sql }) {
      const rows = await sql`
        SELECT DISTINCT category FROM products
        WHERE category IS NOT NULL AND category != ''
        ORDER BY category
      `;
      return json(200, { data: rows.map((r) => r.category) });
    },
  },

  // ── coupons — códigos de descuento ───────────────────────────────────────
  coupons: {
    async GET({ id, qs, sql }) {
      if (id) {
        const [row] = await sql`SELECT * FROM promo_codes WHERE id = ${id}`;
        return row ? json(200, { data: row }) : json(404, { error: 'Código no encontrado' });
      }

      const page = Math.max(1, parseInt(qs.page || '1', 10));
      const pageSize = Math.min(50, parseInt(qs.pageSize || '20', 10));
      const offset = (page - 1) * pageSize;
      const search = qs.search ? `%${qs.search}%` : null;
      const activeF = qs.active === 'true' ? true : qs.active === 'false' ? false : null;
      const archived = qs.archived === 'true';

      const filter = sql`
        WHERE archived = ${archived}
          ${search !== null ? sql`AND code ILIKE ${search}` : sql``}
          ${activeF !== null ? sql`AND active = ${activeF}` : sql``}
      `;

      const rows = await sql`
        SELECT * FROM promo_codes ${filter}
        ORDER BY created_time DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `;
      const [{ total }] = await sql`
        SELECT COUNT(*)::int AS total FROM promo_codes ${filter}
      `;
      return json(200, { data: rows, total, page, pageSize });
    },

    async POST({ body, sql }) {
      const discountType = sanitizeDiscountType(body.discount_type);
      const value = parseInt(body.discount_value, 10);
      const code = normalizeCode(body.code);

      if (!code) return json(400, { error: 'El código es requerido' });
      if (!discountType) return json(400, { error: 'Tipo de descuento inválido' });
      if (!Number.isInteger(value) || value <= 0) {
        return json(400, { error: 'El valor del descuento debe ser un número positivo' });
      }
      if (discountType === 'percent' && (value < 1 || value > 100)) {
        return json(400, { error: 'Un descuento en porcentaje debe estar entre 1 y 100' });
      }

      const id = `prm_${crypto.randomBytes(5).toString('hex')}`;
      const [created] = await sql`
        INSERT INTO promo_codes (
          id, code, description, discount_type, discount_value,
          min_subtotal, max_discount, starts_at, expires_at, max_uses, active
        )
        VALUES (
          ${id}, ${code}, ${body.description ?? ''}, ${discountType}, ${value},
          ${sanitizeNullableInt(body.min_subtotal) ?? 0},
          ${sanitizeNullableInt(body.max_discount)},
          ${sanitizeOptionalDate(body.starts_at)},
          ${sanitizeOptionalDate(body.expires_at)},
          ${sanitizeNullableInt(body.max_uses)},
          ${body.active === false ? false : true}
        )
        RETURNING *
      `;
      return json(201, { data: created });
    },

    async PUT({ id, body, sql }) {
      if (!id) return json(400, { error: 'ID requerido' });

      const discountType =
        body.discount_type !== undefined ? sanitizeDiscountType(body.discount_type) : undefined;
      if (body.discount_type !== undefined && !discountType) {
        return json(400, { error: 'Tipo de descuento inválido' });
      }
      const value =
        body.discount_value !== undefined ? parseInt(body.discount_value, 10) : undefined;
      if (body.discount_value !== undefined && (!Number.isInteger(value) || value <= 0)) {
        return json(400, { error: 'El valor del descuento debe ser un número positivo' });
      }
      if (
        discountType === 'percent' && value !== undefined && (value < 1 || value > 100)
      ) {
        return json(400, { error: 'Un descuento en porcentaje debe estar entre 1 y 100' });
      }

      const nextCode = body.code !== undefined ? normalizeCode(body.code) : undefined;
      if (nextCode === '') return json(400, { error: 'El código no puede quedar vacío' });

      const [updated] = await sql`
        UPDATE promo_codes SET
          code            = COALESCE(${nextCode ?? null}, code),
          description     = COALESCE(${body.description ?? null}, description),
          discount_type   = COALESCE(${discountType ?? null}, discount_type),
          discount_value  = COALESCE(${value ?? null}, discount_value),
          min_subtotal    = COALESCE(${body.min_subtotal === undefined ? null : sanitizeNullableInt(body.min_subtotal) ?? 0}, min_subtotal),
          max_discount    = ${body.max_discount === undefined ? sql`max_discount` : sanitizeNullableInt(body.max_discount)},
          starts_at       = ${body.starts_at === undefined ? sql`starts_at` : sanitizeOptionalDate(body.starts_at)},
          expires_at      = ${body.expires_at === undefined ? sql`expires_at` : sanitizeOptionalDate(body.expires_at)},
          max_uses        = ${body.max_uses === undefined ? sql`max_uses` : sanitizeNullableInt(body.max_uses)},
          active          = COALESCE(${body.active === undefined ? null : body.active === true}, active),
          archived        = COALESCE(${body.archived === undefined ? null : body.archived === true}, archived)
        WHERE id = ${id}
        RETURNING *
      `;
      return updated ? json(200, { data: updated }) : json(404, { error: 'Código no encontrado' });
    },
  },

  // ── orders ────────────────────────────────────────────────────────────────
  orders: {
    async GET({ id, qs, sql }) {
      if (id) {
        const [order] = await sql`
          SELECT * FROM orders WHERE id = ${id}
        `;
        if (!order) return json(404, { error: 'Orden no encontrada' });
        const items = await sql`
          SELECT product_id, product_name, quantity, unit_price, original_unit_price, subtotal
          FROM order_items WHERE order_id = ${id} ORDER BY created_at
        `;
        return json(200, { data: { ...order, items } });
      }

      const page = Math.max(1, parseInt(qs.page || '1', 10));
      const pageSize = Math.min(50, parseInt(qs.pageSize || '20', 10));
      const offset = (page - 1) * pageSize;
      const status = qs.status || null;
      const archived = qs.archived === 'true';

      const rows = await sql`
        SELECT o.id, o.status, o.total_amount, o.customer_name, o.customer_email,
               o.shipping_city, o.shipping_region, o.mp_payment_id, o.channel,
               o.discount_code, o.discount_amount,
               o.archived, o.created_at, o.updated_at,
               COUNT(oi.id)::int AS items_count
        FROM orders o
        LEFT JOIN order_items oi ON oi.order_id = o.id
        WHERE o.archived = ${archived}
          ${status ? sql`AND o.status = ${status}::order_status` : sql``}
        GROUP BY o.id
        ORDER BY o.created_at DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `;
      const [{ total }] = await sql`
        SELECT COUNT(*)::int AS total FROM orders
        WHERE archived = ${archived}
          ${status ? sql`AND status = ${status}::order_status` : sql``}
      `;
      return json(200, { data: rows, total, page, pageSize });
    },

    async PUT({ id, body, sql }) {
      if (!id) return json(400, { error: 'ID requerido' });
      const { status, notes, archived } = body;

      // Solo status, solo notes, solo archived, o combinación
      if (!status && notes === undefined && archived === undefined)
        return json(400, { error: 'status, notes o archived requerido' });

      const [updated] = await sql`
        UPDATE orders
        SET
          status   = ${status ? sql`${status}::order_status` : sql`status`},
          notes    = ${notes !== undefined ? notes || null : sql`notes`},
          archived = COALESCE(${archived ?? null}, archived)
        WHERE id = ${id}
        RETURNING id, status, notes, archived, updated_at
      `;
      return updated ? json(200, { data: updated }) : json(404, { error: 'Orden no encontrada' });
    },

    // POST /admin-api/orders/:id  { tracking_number } — guarda el N° de OS y envía
    // el email de seguimiento (Blue Express) al cliente.
    async POST({ id, body, sql }) {
      if (!id) return json(400, { error: 'ID requerido' });

      const trackingNumber = String(body.tracking_number ?? '').trim();
      if (!/^[A-Za-z0-9-]{4,30}$/.test(trackingNumber)) {
        return json(400, { error: 'Ingresa un N° de OS válido (sin espacios)' });
      }

      const [order] = await sql`SELECT * FROM orders WHERE id = ${id}`;
      if (!order) return json(404, { error: 'Orden no encontrada' });
      if (order.status !== 'approved') {
        return json(400, { error: 'Solo se puede enviar seguimiento de órdenes aprobadas' });
      }

      // Guardamos el N° de OS antes de enviar: si falla el email, queda para reintentar.
      await sql`UPDATE orders SET tracking_number = ${trackingNumber} WHERE id = ${id}`;

      const emailData = {
        customerName: order.customer_name,
        orderId: order.id,
        trackingNumber,
        carrier: 'Blue Express',
        trackingUrl: blueTrackingUrl(trackingNumber),
      };

      const result = await sendEmail({
        to: order.customer_email,
        subject: seguimientoEnvioSubject(emailData),
        html: seguimientoEnvioHTML(emailData),
        text: seguimientoEnvioText(emailData),
      });

      if (result?.error) {
        return json(502, { error: `No se pudo enviar el email: ${result.error}` });
      }
      if (result?.skipped) {
        return json(503, { error: 'Email no configurado: faltan credenciales del proveedor' });
      }

      const [updated] = await sql`
        UPDATE orders SET tracking_sent_at = now() WHERE id = ${id}
        RETURNING id, tracking_number, tracking_sent_at, updated_at
      `;
      return json(200, { data: { ...updated, tracking_url: emailData.trackingUrl } });
    },
  },

  // ── settings ─────────────────────────────────────────────────────────────
  settings: {
    async GET({ qs, sql }) {
      const rows = await sql`SELECT key, value FROM settings ORDER BY key`;
      const data = Object.fromEntries(rows.map((r) => [r.key, r.value]));

      // Estado de integraciones (solo booleanos, sin exponer secrets)
      if (qs.integrations === '1') {
        const mpToken = process.env.MERCADOPAGO_ACCESS_TOKEN || '';
        data._integrations = JSON.stringify({
          mercadopago: {
            configured: !!mpToken,
            mode: mpToken.startsWith('TEST-')
              ? 'sandbox'
              : mpToken.startsWith('APP_USR-')
                ? 'production'
                : 'unknown',
          },
          email: {
            provider: process.env.EMAIL_PROVIDER || 'resend',
            configured: !!(process.env.RESEND_API_KEY || process.env.MAILGUN_API_KEY),
          },
          database: { configured: !!process.env.NEON_DATABASE_URL },
        });
      }

      return json(200, { data });
    },

    async PUT({ body, sql }) {
      const entries = Object.entries(body).filter(([k]) => !k.startsWith('_'));
      if (!entries.length) return json(400, { error: 'Sin cambios' });

      for (const [key, value] of entries) {
        await sql`
          INSERT INTO settings (key, value)
          VALUES (${key}, ${String(value ?? '')})
          ON CONFLICT (key) DO UPDATE SET value = ${String(value ?? '')}
        `;
      }
      return json(200, { data: Object.fromEntries(entries) });
    },
  },

  // ── dashboard ─────────────────────────────────────────────────────
  dashboard: {
    async GET({ qs, sql }) {
      // period: today (default) | 7d | 30d | 6m | all
      const period = qs.period || 'today';

      const dateFilter =
        {
          today: sql`created_at >= CURRENT_DATE`,
          '7d': sql`created_at >= NOW() - INTERVAL '7 days'`,
          '30d': sql`created_at >= NOW() - INTERVAL '30 days'`,
          '6m': sql`created_at >= NOW() - INTERVAL '6 months'`,
          all: sql`true`,
        }[period] ?? sql`created_at >= CURRENT_DATE`;

      const [stats] = await sql`
        SELECT COUNT(*)::int                               AS orders_count,
               COALESCE(SUM(total_amount) FILTER (WHERE status = 'approved'), 0)::int AS revenue,
               COUNT(*) FILTER (WHERE status = 'approved')::int AS approved_count
        FROM orders WHERE archived = false AND ${dateFilter}
      `;
      const [pending] = await sql`
        SELECT COUNT(*)::int AS count FROM orders WHERE status = 'pending' AND archived = false
      `;
      const [lowStock] = await sql`
        SELECT COUNT(*)::int AS count FROM products
        WHERE stock < 5 AND visible = true AND archived = false
      `;
      const [products] = await sql`
        SELECT COUNT(*)::int AS count FROM products WHERE visible = true AND archived = false
      `;

      return json(200, {
        data: {
          orders_count: stats.orders_count,
          approved_count: stats.approved_count,
          revenue: stats.revenue,
          pending: pending.count,
          low_stock: lowStock.count,
          products: products.count,
          period,
        },
      });
    },
  },

  // ── images — galería por producto ──────────────────────────────────────────
  images: {
    async GET({ id, qs, sql }) {
      if (id) {
        // GET /admin-api/images/:id — detalle de una imagen (poco usado)
        const [img] = await sql`SELECT * FROM product_images WHERE id = ${id}`;
        return img ? json(200, { data: img }) : json(404, { error: 'Imagen no encontrada' });
      }
      const productId = qs.productId;
      if (!productId) return json(400, { error: 'productId requerido' });
      const rows = await sql`
        SELECT id, url, filename, is_cover, position, size, type
        FROM product_images
        WHERE product_id = ${productId}
        ORDER BY is_cover DESC, position ASC
      `;
      return json(200, { data: rows });
    },

    async PUT({ id, body, sql }) {
      // PUT /admin-api/images/:id  { is_cover: true } — cambiar portada
      if (!id) return json(400, { error: 'ID requerido' });
      if (body.is_cover !== true) return json(400, { error: 'Solo is_cover=true es válido' });
      const [img] = await sql`
        UPDATE product_images SET is_cover = true WHERE id = ${id} RETURNING *
      `;
      return img ? json(200, { data: img }) : json(404, { error: 'Imagen no encontrada' });
    },

    async DELETE({ id, sql }) {
      // DELETE /admin-api/images/:id
      if (!id) return json(400, { error: 'ID requerido' });
      const [img] = await sql`
        DELETE FROM product_images WHERE id = ${id}
        RETURNING url, filename, is_cover
      `;
      if (!img) return json(404, { error: 'Imagen no encontrada' });

      // Intentar borrar de UploadThing (best-effort, no falla si hay error)
      try {
        const key = img.url.split('/f/').pop();
        if (key && img.url.includes('/f/')) {
          const utapi = new UTApi();
          await utapi.deleteFiles([key]);
        }
      } catch (e) {
        console.warn('admin-api [DELETE images]: no se pudo borrar de UploadThing:', e.message);
      }

      return json(200, { data: img });
    },
  },

  // ── upload — sube imagen a UploadThing e inserta en product_images ──────────
  upload: {
    async POST({ body, sql }) {
      const { filename, contentType, base64, productId, setAsCover = false } = body;

      if (!filename || !contentType || !base64 || !productId)
        return json(400, { error: 'filename, contentType, base64 y productId son requeridos' });

      // Convertir base64 → File (Node 20+)
      const buffer = Buffer.from(base64, 'base64');
      const file = new File([buffer], filename, { type: contentType });

      const utapi = new UTApi();
      const { data, error } = await utapi.uploadFiles(file);

      if (error || !data) {
        console.error('admin-api [POST upload]:', error);
        return json(500, { error: error?.message ?? 'Error al subir imagen' });
      }

      // Calcular posición (siguiente disponible)
      const [{ next_pos }] = await sql`
        SELECT COALESCE(MAX(position), -1) + 1 AS next_pos
        FROM product_images WHERE product_id = ${productId}
      `;

      const imageId = `img_${crypto.randomBytes(5).toString('hex')}`;
      const [image] = await sql`
        INSERT INTO product_images
          (id, product_id, url, filename, size, type, variant, position, is_cover)
        VALUES (
          ${imageId}, ${productId},
          ${data.ufsUrl ?? data.url},
          ${filename}, ${buffer.length}, ${contentType},
          'large', ${next_pos}, ${setAsCover}
        )
        RETURNING *
      `;

      return json(201, { data: image });
    },
  },
};

// ── Handler principal ──────────────────────────────────────────────────────────
exports.handler = async (event) => {
  // 1. Verificar JWT
  const jwtSecret = process.env.ADMIN_JWT_SECRET;
  if (!jwtSecret) return json(500, { error: 'Servidor no configurado' });

  try {
    verifyJWT(event.headers.authorization || '', jwtSecret);
  } catch (e) {
    return json(401, { error: e.message });
  }

  // 2. Parsear ruta y método
  const { resource, id } = parsePath(event.path);
  const method = event.httpMethod;

  const resourceHandler = handlers[resource];
  if (!resourceHandler) return json(404, { error: `Recurso desconocido: ${resource}` });

  const methodHandler = resourceHandler[method];
  if (!methodHandler) return json(405, { error: 'Método no permitido' });

  // 3. Ejecutar
  try {
    const sql = neon(process.env.NEON_DATABASE_URL);
    const body = event.body ? JSON.parse(event.body) : {};
    const qs = event.queryStringParameters || {};
    return await methodHandler({ id, body, qs, sql });
  } catch (error) {
    console.error(`admin-api [${method} ${resource}/${id}]:`, error.message);
    return json(500, { error: error.message || 'Error interno del servidor' });
  }
};
