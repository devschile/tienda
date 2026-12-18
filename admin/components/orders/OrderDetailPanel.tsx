import {
  X,
  Loader2,
  MapPin,
  Mail,
  Package,
  Save,
  Truck,
  Terminal,
  Copy,
  Check,
  Store,
} from 'lucide-react';
import { useAdminOne, useAdminMutation } from '../../hooks/useAdminData';
import { adminFetch } from '../../utils/adminFetch';
import { useState, useEffect } from 'react';
import posthog from '../../../lib/posthog';

interface OrderItem {
  product_id: string;
  product_name: string;
  quantity: number;
  unit_price: number;
  original_unit_price: number | null;
  subtotal: number;
}

interface Order {
  id: string;
  status: string;
  total_amount: number;
  customer_name: string;
  customer_email: string;
  shipping_address: string | null;
  shipping_city: string | null;
  shipping_region: string | null;
  shipping_zip: string | null;
  mp_payment_id: string | null;
  wants_newsletter: boolean;
  channel: 'web' | 'cli';
  discount_code: string | null;
  discount_type: string | null;
  discount_amount: number;
  notes: string | null;
  tracking_number: string | null;
  tracking_sent_at: string | null;
  created_at: string;
  updated_at: string;
  items: OrderItem[];
}

interface Props {
  orderId: string | null;
  onClose: () => void;
  onSaved: () => void;
}

const formatCLP = (n: number) =>
  new Intl.NumberFormat('es-CL', {
    style: 'currency',
    currency: 'CLP',
    minimumFractionDigits: 0,
  }).format(n);

const formatDate = (s: string) =>
  new Date(s).toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short', hour12: false });

export const STATUS_CONFIG: Record<string, { label: string; color: string; dot: string }> = {
  pending: { label: 'Pendiente', color: 'bg-amber-100 text-amber-700', dot: 'bg-amber-400' },
  approved: { label: 'Aprobado', color: 'bg-green-100 text-green-700', dot: 'bg-green-500' },
  rejected: { label: 'Rechazado', color: 'bg-red-100 text-red-700', dot: 'bg-red-500' },
  pending_transfer: {
    label: 'Transferencia',
    color: 'bg-blue-100 text-blue-700',
    dot: 'bg-blue-500',
  },
  refunded: { label: 'Reembolsado', color: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' },
  cancelled: { label: 'Cancelado', color: 'bg-slate-100 text-slate-400', dot: 'bg-slate-300' },
};

const NEXT_STATUSES: Record<string, string[]> = {
  pending: ['approved', 'rejected', 'cancelled'],
  approved: ['refunded', 'cancelled'],
  pending_transfer: ['approved', 'rejected', 'cancelled'],
  rejected: [],
  refunded: [],
  cancelled: [],
};

export function ChannelBadge({ channel }: { channel?: string | null }) {
  if (channel !== 'cli') return null;
  return (
    <span
      title="Comprado por CLI"
      className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-semibold bg-slate-800 text-white"
    >
      <Terminal className="h-3 w-3" />
      CLI
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const cfg = STATUS_CONFIG[status] ?? {
    label: status,
    color: 'bg-slate-100 text-slate-600',
    dot: 'bg-slate-400',
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${cfg.color}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full ${cfg.dot}`} />
      {cfg.label}
    </span>
  );
}

export function OrderDetailPanel({ orderId, onClose, onSaved }: Props) {
  const { data: order, loading, refetch } = useAdminOne<Order>('orders', orderId);
  const { update, loading: saving } = useAdminMutation<Order>('orders');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [notesSaved, setNotesSaved] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);
  const [trackingInput, setTrackingInput] = useState('');
  const [sendingTracking, setSendingTracking] = useState(false);
  const [trackingMsg, setTrackingMsg] = useState<{ type: 'ok' | 'error'; text: string } | null>(
    null,
  );

  // Sincronizar textarea cuando carga la orden
  useEffect(() => {
    if (order) {
      setNotes(order.notes ?? '');
      setTrackingInput(order.tracking_number ?? '');
      setTrackingMsg(null);
    }
  }, [order?.id]);

  const sendTrackingEmail = async () => {
    if (!order || !trackingInput.trim()) return;
    setSendingTracking(true);
    setTrackingMsg(null);
    try {
      await adminFetch(`orders/${order.id}`, {
        method: 'POST',
        body: JSON.stringify({ tracking_number: trackingInput.trim() }),
      });
      posthog.capture('admin_order_tracking_sent', { order_id: order.id });
      setTrackingMsg({
        type: 'ok',
        text: `Email de seguimiento enviado a ${order.customer_email}`,
      });
      refetch();
    } catch (e) {
      setTrackingMsg({
        type: 'error',
        text: e instanceof Error ? e.message : 'No se pudo enviar el email',
      });
    } finally {
      setSendingTracking(false);
    }
  };

  const saveNotes = async () => {
    if (!orderId) return;
    const result = await update(orderId, { notes: notes || null });
    if (!result) return;

    posthog.capture('admin_order_notes_saved', {
      has_notes: Boolean(notes.trim()),
    });
    setNotesSaved(true);
    setTimeout(() => setNotesSaved(false), 2000);
  };

  // Copia la dirección en el formato de una etiqueta de envío (una línea por
  // campo), para pegarla directo en el courier sin transcribirla a mano.
  const copyAddress = async () => {
    if (!order) return;
    const text = [
      order.customer_name,
      order.shipping_address,
      [order.shipping_city, order.shipping_region].filter(Boolean).join(', '),
      order.shipping_zip ? `CP ${order.shipping_zip}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setAddressCopied(true);
      setTimeout(() => setAddressCopied(false), 2000);
    } catch {
      // Clipboard bloqueado (contexto no seguro o permisos): no rompemos el panel.
    }
  };

  const handleStatusChange = async (newStatus: string) => {
    if (!orderId || !order) return;
    setConfirm(null);
    const result = await update(orderId, { status: newStatus });
    if (!result) return;

    posthog.capture('admin_order_status_updated', {
      previous_status: order.status,
      status: newStatus,
    });
    onSaved();
  };

  const nextStatuses = order ? (NEXT_STATUSES[order.status] ?? []) : [];

  // El tier cobrado viaja dentro del nombre del item ("Envío a domicilio (M)");
  // lo extraemos para mostrarlo como badge propio y dejar la fila con el nombre
  // limpio. Si el envío salió gratis no hay item — y por lo tanto no hay tier.
  const shippingItem = (order?.items ?? []).find((i) => i.product_id === 'shipping') ?? null;
  const shippingTier =
    shippingItem?.product_name.match(/\(([^)]+)\)\s*$/)?.[1]?.toUpperCase() ?? null;
  const hasShippingAddress = Boolean(order?.shipping_address);

  if (!orderId) return null;

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px]" onClick={onClose} />
      <div className="fixed right-0 top-0 h-full w-full max-w-2xl z-50 bg-white shadow-2xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 shrink-0">
          <div>
            <h2 className="font-semibold text-slate-800">Detalle de orden</h2>
            {order && (
              <p className="text-xs text-slate-400 mt-0.5 font-mono">{order.id.substring(0, 8)}…</p>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-400 transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading ? (
          <div className="flex-1 flex items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-slate-300" />
          </div>
        ) : !order ? (
          <div className="flex-1 flex items-center justify-center text-sm text-slate-400">
            Orden no encontrada
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            {/* Estado + cambio */}
            <div className="px-6 py-4 bg-slate-50 border-b border-slate-100">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <StatusBadge status={order.status} />
                  <ChannelBadge channel={order.channel} />
                </div>
                <span className="text-xs text-slate-400">{formatDate(order.created_at)}</span>
              </div>
              {nextStatuses.length > 0 && (
                <div>
                  <p className="text-xs text-slate-500 mb-2">Cambiar estado:</p>
                  <div className="flex flex-wrap gap-2">
                    {nextStatuses.map((s) => {
                      const cfg = STATUS_CONFIG[s];
                      return confirm === s ? (
                        <div key={s} className="flex items-center gap-1.5">
                          <span className="text-xs text-slate-600">¿Confirmar?</span>
                          <button
                            onClick={() => handleStatusChange(s)}
                            disabled={saving}
                            className="px-2.5 py-1 text-xs font-medium bg-slate-800 text-white rounded-lg disabled:opacity-50"
                          >
                            {saving ? '…' : 'Sí'}
                          </button>
                          <button
                            onClick={() => setConfirm(null)}
                            className="px-2.5 py-1 text-xs font-medium border border-slate-200 rounded-lg hover:bg-slate-100"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          key={s}
                          onClick={() => setConfirm(s)}
                          className={`px-3 py-1 rounded-full text-xs font-semibold hover:opacity-75 transition-opacity ${cfg?.color}`}
                        >
                          → {cfg?.label ?? s}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-5 space-y-6">
              {/* Cliente */}
              <section>
                <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-3">
                  Cliente
                </h3>
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-slate-700">
                      {order.customer_name}
                    </span>
                    {order.wants_newsletter && (
                      <span className="text-[10px] bg-violet-100 text-violet-600 px-1.5 py-0.5 rounded-full font-semibold">
                        newsletter ✓
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 text-sm text-slate-500">
                    <Mail className="h-3.5 w-3.5 shrink-0" />
                    {order.customer_email}
                  </div>
                </div>
              </section>

              {/* Envío */}
              <section>
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wide">
                    Envío
                  </h3>
                  <div className="flex items-center gap-1.5">
                    {shippingTier && (
                      <span
                        title={`Tier de envío cobrado: ${shippingTier}`}
                        className="px-2 py-0.5 rounded-full text-[10px] font-bold tracking-wide bg-blue-50 text-blue-600"
                      >
                        {shippingTier}
                      </span>
                    )}
                    {hasShippingAddress && !shippingItem && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-green-50 text-green-600">
                        sin costo
                      </span>
                    )}
                  </div>
                </div>

                {hasShippingAddress ? (
                  <div className="rounded-xl border border-slate-100 bg-slate-50/60 px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-2 min-w-0">
                        <MapPin className="h-3.5 w-3.5 shrink-0 mt-1 text-slate-400" />
                        <address className="not-italic text-sm min-w-0">
                          <p className="font-medium text-slate-700 break-words">
                            {order.shipping_address}
                          </p>
                          {(order.shipping_city || order.shipping_region) && (
                            <p className="text-slate-500 mt-0.5 break-words">
                              {[order.shipping_city, order.shipping_region]
                                .filter(Boolean)
                                .join(', ')}
                            </p>
                          )}
                          <p className="text-xs text-slate-400 mt-0.5">
                            {order.shipping_zip ? `CP ${order.shipping_zip}` : 'Sin código postal'}
                          </p>
                        </address>
                      </div>
                      <button
                        onClick={copyAddress}
                        title="Copiar dirección para la etiqueta de envío"
                        className="flex items-center gap-1 px-2 py-1 text-xs font-medium rounded-lg border border-slate-200 bg-white hover:bg-slate-50 transition-colors shrink-0"
                      >
                        {addressCopied ? (
                          <>
                            <Check className="h-3 w-3 text-green-600" />
                            <span className="text-green-600 font-semibold">Copiada</span>
                          </>
                        ) : (
                          <>
                            <Copy className="h-3 w-3 text-slate-400" />
                            <span className="text-slate-500">Copiar</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded-xl border border-dashed border-slate-200 px-4 py-3 text-sm text-slate-500">
                    <Store className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    Retiro — sin envío a domicilio
                  </div>
                )}

                {order.status === 'approved' && hasShippingAddress && (
                  <div className="mt-3 rounded-xl border border-blue-100 bg-blue-50/60 px-4 py-3">
                    <p className="text-xs font-semibold text-slate-600 mb-2">
                      Seguimiento · Blue Express
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={trackingInput}
                        onChange={(e) => {
                          setTrackingInput(e.target.value);
                          setTrackingMsg(null);
                        }}
                        placeholder="N° de OS (ej. 1234567890)"
                        className="flex-1 min-w-0 px-3 py-1.5 text-sm border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-slate-300 focus:border-slate-400 bg-white text-slate-700 placeholder-slate-400"
                      />
                      <button
                        onClick={sendTrackingEmail}
                        disabled={sendingTracking || !trackingInput.trim()}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 text-white hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0"
                      >
                        {sendingTracking ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Mail className="h-3.5 w-3.5" />
                        )}
                        Enviar email de seguimiento
                      </button>
                    </div>
                    {trackingMsg ? (
                      <p
                        className={`mt-2 text-xs ${
                          trackingMsg.type === 'ok' ? 'text-green-600 font-medium' : 'text-red-500'
                        }`}
                      >
                        {trackingMsg.type === 'ok' ? '✓ ' : ''}
                        {trackingMsg.text}
                      </p>
                    ) : order.tracking_sent_at ? (
                      <p className="mt-2 text-xs text-slate-400">
                        Último envío: {formatDate(order.tracking_sent_at)} ·{' '}
                        <a
                          href={`https://www.blue.cl/enviar/seguimiento?n_seguimiento=${encodeURIComponent(order.tracking_number ?? '')}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-blue-600 hover:underline"
                        >
                          Ver en Blue Express ↗
                        </a>
                      </p>
                    ) : null}
                  </div>
                )}
              </section>

              {/* Productos + Envío */}
              <section>
                {(() => {
                  // ── Breakdown total (subtotal, envío, descuento, total) ───────────────
                  const all = order.items ?? [];
                  const productItems = all.filter((i) => i.product_id !== 'shipping');
                  const shippingCost = shippingItem?.subtotal ?? 0;
                  const discount =
                    order.discount_code && order.discount_amount > 0
                      ? {
                          code: order.discount_code,
                          type: order.discount_type,
                          amount: order.discount_amount,
                        }
                      : null;
                  const isShippingPromo = discount?.type === 'shipping';
                  const subtotal =
                    order.total_amount -
                    shippingCost +
                    (discount && !isShippingPromo ? discount.amount : 0);

                  return (
                    <>
                      <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wide mb-3">
                        Productos ({productItems.length})
                      </h3>
                      <div className="space-y-2">
                        {productItems.map((item, i) => {
                          const hasDiscount =
                            item.original_unit_price && item.original_unit_price > item.unit_price;
                          return (
                            <div
                              key={i}
                              className="flex items-start gap-3 py-2.5 border-b border-slate-100 last:border-0"
                            >
                              <div className="w-7 h-7 rounded-lg bg-slate-100 flex items-center justify-center shrink-0 mt-0.5">
                                <Package className="h-3.5 w-3.5 text-slate-400" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <p className="text-sm font-medium text-slate-700 line-clamp-1">
                                  {item.product_name}
                                </p>
                                <p className="text-xs text-slate-400">×{item.quantity}</p>
                              </div>
                              <div className="text-right shrink-0">
                                <p className="text-sm font-semibold text-slate-700">
                                  {formatCLP(item.subtotal)}
                                </p>
                                {hasDiscount && (
                                  <p className="text-xs text-slate-400 line-through">
                                    {formatCLP(
                                      (item.original_unit_price ?? item.unit_price) * item.quantity,
                                    )}
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Fila de envío (si existe) */}
                      {shippingItem && (
                        <div className="flex items-center gap-3 py-2.5 border-b border-slate-100">
                          <div className="w-7 h-7 rounded-lg bg-blue-50 flex items-center justify-center shrink-0">
                            <Truck className="h-3.5 w-3.5 text-blue-500" />
                          </div>
                          <div className="flex-1 min-w-0 flex items-center gap-1.5">
                            <p className="text-sm font-medium text-slate-700">Envío a domicilio</p>
                            {shippingTier && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold tracking-wide bg-blue-50 text-blue-600">
                                {shippingTier}
                              </span>
                            )}
                          </div>
                          <p className="text-sm font-semibold text-slate-700">
                            {formatCLP(shippingCost)}
                          </p>
                        </div>
                      )}

                      {/* Breakdown total */}
                      <div className="mt-4 rounded-xl overflow-hidden border border-slate-100">
                        {(shippingItem || discount) && (
                          <div className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-b border-slate-100">
                            <span className="text-xs text-slate-500">Subtotal productos</span>
                            <span className="text-sm font-medium text-slate-600">
                              {formatCLP(subtotal)}
                            </span>
                          </div>
                        )}
                        {shippingItem && (
                          <div className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-b border-slate-100">
                            <span className="text-xs text-slate-500">Envío</span>
                            <span className="text-sm font-medium text-slate-600">
                              {formatCLP(shippingCost)}
                            </span>
                          </div>
                        )}
                        {discount && discount.type === 'shipping' && (
                          <div className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-b border-slate-100">
                            <span className="text-xs text-slate-500">
                              Envío gratis ({discount.code})
                            </span>
                            <span className="text-sm font-semibold text-green-600">
                              −{formatCLP(discount.amount)}
                            </span>
                          </div>
                        )}
                        {discount && discount.type !== 'shipping' && (
                          <div className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-b border-slate-100">
                            <span className="text-xs text-slate-500">
                              Descuento ({discount.code})
                            </span>
                            <span className="text-sm font-semibold text-green-600">
                              −{formatCLP(discount.amount)}
                            </span>
                          </div>
                        )}
                        <div className="flex items-center justify-between px-4 py-3 bg-white">
                          <span className="text-sm font-semibold text-slate-700">Total</span>
                          <span className="text-xl font-bold text-slate-800">
                            {formatCLP(order.total_amount)}
                          </span>
                        </div>
                      </div>
                    </>
                  );
                })()}
              </section>

              {order.mp_payment_id && (
                <p className="text-xs text-slate-400 font-mono">MP: {order.mp_payment_id}</p>
              )}

              {/* Notas internas */}
              <section>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wide">
                    Notas internas
                  </h3>
                  <button
                    onClick={saveNotes}
                    disabled={saving}
                    className="flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg transition-colors disabled:opacity-50 "
                  >
                    {notesSaved ? (
                      <span className="text-green-600 font-semibold">✓ Guardado</span>
                    ) : (
                      <>
                        <Save className="h-3 w-3 text-slate-400" />
                        <span className="text-slate-500">Guardar</span>
                      </>
                    )}
                  </button>
                </div>
                <textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={4}
                  placeholder="Agrega notas sobre este pedido (solo visible en el admin)…"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg outline-none focus:ring-2 focus:ring-slate-300 focus:border-slate-400 resize-none transition-colors text-slate-700 placeholder-slate-400"
                />
              </section>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
