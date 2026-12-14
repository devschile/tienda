// Aviso a Soy cuando la Tienda vende la membresía Gold.
//
// La preferencia de MercadoPago que crea la Tienda notifica al webhook de la
// Tienda, no al de Soy. Sin este aviso una membresía pagada nunca llega a Soy:
// el comprador paga, pero sigue free hasta que alguien le otorgue el gold a mano
// (y Culpeo, que copia a Soy, nunca registra el ingreso).
//
// Diseño:
//   - La Tienda solo NOMBRA el pago (su id de MercadoPago). Soy relee el pago en
//     MercadoPago y no confía en nada que mande la Tienda: ni monto, ni correo,
//     ni estado. Por eso el body es un solo campo.
//   - Se usa un token de escritura propio (SOY_ORDERS_TOKEN). El token de solo
//     lectura que ya comparten (SOY_MEMBERS_API / members/status) es rechazado
//     por Soy en esta ruta: una credencial de consulta nunca debe poder otorgar
//     gold.
//   - Idempotente: Soy registra el grant con la clave (source, source_ref) =
//     (mercadopago, id del pago), la misma que usa su propio webhook. Reenviar el
//     aviso, o que avisen la Tienda y el webhook de Soy, nunca otorga dos períodos.
//   - Best-effort: nunca lanza. Si Soy no responde, se registra en el log y el
//     gold se otorga a mano; la orden de la Tienda igual queda aprobada.
//
// Configurar en Netlify:
//   SOY_ORDERS_TOKEN    → el mismo valor que NUXT_TIENDA_ORDERS_TOKEN en Soy
//   SOY_GOLD_PRODUCT_IDS → ids `prod_...` de los productos que entregan gold,
//                          separados por coma. Vacío = ningún aviso.
//   SOY_MEMBERS_API_URL → base de Soy (ya existe; default https://soy.devschile.cl)

const SOY_ORDER_TIMEOUT_MS = 8000;

function soyBase(env) {
  return String(env?.SOY_MEMBERS_API_URL || 'https://soy.devschile.cl').replace(/\/+$/, '');
}

function soyOrdersUrl(env) {
  return `${soyBase(env)}/api/tienda/orders`;
}

/** Ids de producto que entregan gold, normalizados. [] si no está configurado. */
function goldProductIds(env) {
  return String(env?.SOY_GOLD_PRODUCT_IDS || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

/** ¿Esta orden incluye un producto que entrega gold? */
function isGoldOrder(order, env) {
  const goldIds = new Set(goldProductIds(env));
  if (goldIds.size === 0) return false;
  return (order?.items || []).some((item) => goldIds.has(String(item?.product_id || '').trim()));
}

/**
 * Avisa a Soy del pago aprobado de una orden con membresía.
 *
 * Devuelve { skipped: <motivo> } cuando no hay nada que avisar, o
 * { skipped: false, status } con el HTTP que respondió Soy (0 = no respondió).
 * Nunca lanza.
 */
async function notifySoyOrder(
  order,
  { env, fetch = globalThis.fetch, timeoutMs = SOY_ORDER_TIMEOUT_MS } = {},
) {
  env = env || process.env;
  if (!isGoldOrder(order, env)) return { skipped: 'not_gold_order' };
  const token = String(env.SOY_ORDERS_TOKEN || '').trim();
  if (!token) return { skipped: 'not_configured' };
  const paymentId = String(order?.mp_payment_id || '').trim();
  if (!paymentId) return { skipped: 'no_payment_id' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(soyOrdersUrl(env), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ paymentId }),
      signal: controller.signal,
    });
    // El estado ya llegó: leer (y descartar) el cuerpo no debe poder cambiarlo.
    await Promise.resolve(res.arrayBuffer?.()).catch(() => {});
    return { skipped: false, status: res.status };
  } catch (err) {
    const reason = err?.name === 'AbortError' ? `sin respuesta en ${timeoutMs}ms` : err?.message;
    console.error(`soy-orders: no se pudo avisar a Soy (pago ${paymentId}): ${reason}`);
    return { skipped: false, status: 0 };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  SOY_ORDER_TIMEOUT_MS,
  isGoldOrder,
  notifySoyOrder,
  soyOrdersUrl,
};
