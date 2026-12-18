const { emailHeader, emailFooter, emailWrap } = require('../partials');

// Seguimiento Blue Express: el N° de OS va como n_seguimiento en la URL.
const BLUE_TRACKING_URL = 'https://www.blue.cl/enviar/seguimiento?n_seguimiento=';

function blueTrackingUrl(trackingNumber) {
  return `${BLUE_TRACKING_URL}${encodeURIComponent(String(trackingNumber || '').trim())}`;
}

function esc(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Email al cliente cuando su pedido ya fue despachado.
 * Incluye el número de seguimiento destacado y, si se pasa trackingUrl,
 * un botón para seguirlo directo en el sitio del courier.
 */
function seguimientoEnvioHTML({
  customerName = '',
  orderId = '',
  trackingNumber = '',
  carrier = '',
  trackingUrl = '',
  siteUrl = 'https://tienda.devschile.cl',
}) {
  const carrierBlock = carrier
    ? `<p style="margin:0 0 6px;color:#7a6b63;font-size:11px;text-transform:uppercase;letter-spacing:1.5px;">${esc(carrier)}</p>`
    : '';

  const trackingBtn = trackingUrl
    ? `
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:24px;">
        <tr><td style="text-align:center;">
          <a href="${esc(trackingUrl)}"
             style="display:inline-block;background:linear-gradient(135deg,#b45b38,#85422b);color:#fefefe;text-decoration:none;padding:14px 36px;border-radius:12px;font-size:15px;font-weight:700;">
            Seguir mi envío &rarr;
          </a>
        </td></tr>
      </table>`
    : '';

  const orderRefBlock = orderId
    ? `
      <p style="margin:24px 0 0;color:#7a6b63;font-size:12px;line-height:1.6;">
        N° de orden: <code style="background:#f5ece4;padding:2px 6px;border-radius:4px;font-size:11px;">${esc(
          String(orderId).substring(0, 8),
        )}...</code>
      </p>`
    : '';

  const rows = `
    ${emailHeader('Tu pedido está en camino 📦')}

    <!-- Status banner -->
    <tr><td style="background:#f0f9ff;padding:16px 32px;border-left:4px solid #7dd3fc;">
      <p style="margin:0;color:#0369a1;font-size:14px;line-height:1.7;">
        ¡Buenas noticias! Tu pedido ya fue despachado y está en camino.
      </p>
    </td></tr>

    <tr><td style="background:#ffffff;padding:32px;">
      <p style="margin:0 0 24px;color:#2d1a12;font-size:16px;">Hola <strong>${esc(customerName)}</strong>,</p>
      <p style="margin:0 0 24px;color:#7a6b63;font-size:14px;line-height:1.7;">
        Aquí tienes el número de seguimiento de tu compra:
      </p>

      <!-- Tracking card -->
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#f5ece4;border-radius:12px;padding:24px;">
        <tr><td style="text-align:center;">
          ${carrierBlock}
          <p style="margin:0 0 6px;color:#7a6b63;font-size:11px;text-transform:uppercase;letter-spacing:1px;">Número de seguimiento</p>
          <p style="margin:0;color:#2d1a12;font-size:24px;font-weight:700;font-family:'Courier New',Courier,monospace;letter-spacing:1px;word-break:break-all;">${esc(
            trackingNumber,
          )}</p>
        </td></tr>
      </table>

      ${trackingBtn}
      ${orderRefBlock}

      <p style="margin:24px 0 0;color:#2d1a12;font-size:14px;line-height:1.7;text-align:center;">
        ¡Gracias por tu compra! 💛<br>
        <span style="color:#7a6b63;font-size:13px;">Gracias por apoyar a la comunidad devsChile.</span>
      </p>

      <p style="margin:16px 0 0;color:#7a6b63;font-size:13px;line-height:1.7;border-top:1px solid #f0ebe5;padding-top:16px;">
        Si tienes dudas sobre tu envío, escríbenos a
        <a href="mailto:huemul@devschile.cl" style="color:#b45b38;text-decoration:none;font-weight:600;">huemul@devschile.cl</a>
        indicando tu número de orden.
      </p>
    </td></tr>

    ${emailFooter(siteUrl)}`;

  return emailWrap(rows);
}

function seguimientoEnvioSubject({ trackingNumber = '' } = {}) {
  return trackingNumber
    ? `Tu pedido está en camino 📦 — Seguimiento ${trackingNumber}`
    : 'Tu pedido está en camino 📦 — Tienda devsChile';
}

/**
 * Versión en texto plano (fallback y mejor entregabilidad).
 */
function seguimientoEnvioText({
  customerName = '',
  orderId = '',
  trackingNumber = '',
  carrier = '',
  trackingUrl = '',
  siteUrl = 'https://tienda.devschile.cl',
}) {
  const lines = [
    `Hola ${customerName},`,
    '',
    '¡Buenas noticias! Tu pedido de Tienda devsChile ya fue despachado y está en camino.',
    '',
    carrier ? `Courier: ${carrier}` : null,
    `Número de seguimiento: ${trackingNumber}`,
    trackingUrl ? `Síguelo aquí: ${trackingUrl}` : null,
    '',
    orderId ? `N° de orden: ${String(orderId).substring(0, 8)}...` : null,
    '',
    '¡Gracias por tu compra! 💛 Gracias por apoyar a la comunidad devsChile.',
    '',
    'Si tienes dudas sobre tu envío, escríbenos a huemul@devschile.cl indicando tu número de orden.',
    '',
    `Tienda devsChile — ${siteUrl}`,
  ];

  return lines.filter((l) => l !== null).join('\n');
}

module.exports = {
  seguimientoEnvioHTML,
  seguimientoEnvioSubject,
  seguimientoEnvioText,
  blueTrackingUrl,
  BLUE_TRACKING_URL,
};
