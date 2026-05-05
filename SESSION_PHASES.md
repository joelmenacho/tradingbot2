# Fases implementadas: Sesión y riesgo

## Fase 1

- `/session start`
- `/session status`
- `/session close`
- Capital consolidado en JSON.
- Bloqueo de 30 minutos entre sesiones.

## Fase 2

- Bloqueo de órdenes sin sesión activa.
- Bloqueo de entradas en modo protección.
- Validación de exposición máxima: 10% del capital base.
- Telegram y Webhook pasan por las mismas reglas.

## Pendiente para Fase 3

- Cierre automático real de posiciones.
- Cancelación automática global.
- Monitor permanente que cierre por pérdida máxima o trailing.
- Persistencia en SQLite/PostgreSQL.
