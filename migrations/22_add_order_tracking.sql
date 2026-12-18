-- =============================================================================
-- 22_add_order_tracking.sql
-- Seguimiento de envío (Blue Express): N° de OS y fecha de envío del email.
-- =============================================================================
--
-- `tracking_number` guarda el N° de OS que se ingresa en el admin para armar la
-- URL https://www.blue.cl/enviar/seguimiento?n_seguimiento=<tracking_number>.
-- `tracking_sent_at` registra el último envío exitoso del email de seguimiento.
--
-- Para aplicar en NeonDB:
--   psql "$NEON_DATABASE_URL" -f migrations/22_add_order_tracking.sql
-- =============================================================================

ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_number   text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS tracking_sent_at timestamptz;
