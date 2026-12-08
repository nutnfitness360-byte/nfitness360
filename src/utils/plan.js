// ============================================================
// NFITNESS 360 / ARETIA — Candado por plan (feature-gating por tier)
// Módulo PURO: sin React ni Firebase.
//
// Una sola variable por instancia:
//   REACT_APP_PLAN = esencial | avanzado | premium
//
// REGLA DE ORO (compatibilidad): el plan fija los defaults, pero si una
// instancia ya tiene puesta a mano una bandera suelta (p.ej. REACT_APP_DEPORTIVO),
// esa GANA sobre el plan. Así nada de lo que ya existe se rompe mientras migramos.
//
// Por defecto (sin REACT_APP_PLAN) el plan es 'premium' = SIN candado, para que
// las instancias actuales que no tengan la variable sigan con todo encendido.
// ============================================================

const PLAN = String(process.env.REACT_APP_PLAN || 'premium').toLowerCase().trim();

const CAPS = {
  esencial: {
    pacientesMax: 30,
    iaMenus: false,
    recetasFoto: false,
    cobros: false,
    confirmacionCorreo: false,
    inbody: false,
    bioquimica: false,
    cfdi: false,
    deportivo: false,
    isak: false,
    seguimiento15: false,
    soporte: false,
    dominioPropio: false,
    creditoAretia: true,
  },
  avanzado: {
    pacientesMax: Infinity,
    iaMenus: true,
    recetasFoto: true,
    cobros: true,
    confirmacionCorreo: true,
    inbody: true,
    bioquimica: true,
    cfdi: false,
    deportivo: false,
    isak: false,
    seguimiento15: false,
    soporte: true,
    dominioPropio: true,
    creditoAretia: false,
  },
  premium: {
    pacientesMax: Infinity,
    iaMenus: true,
    recetasFoto: true,
    cobros: true,
    confirmacionCorreo: true,
    inbody: true,
    bioquimica: true,
    cfdi: true,
    deportivo: true,
    isak: true,
    seguimiento15: true,
    soporte: true,
    dominioPropio: true,
    creditoAretia: false,
  },
};

const BASE = CAPS[PLAN] || CAPS.premium;

// Lee una bandera booleana del entorno. Devuelve undefined si no está definida
// (entonces manda el plan). Si está definida, gana sobre el plan.
function envBool(k) {
  const v = process.env[k];
  if (v == null || v === '') return undefined;
  return String(v).toLowerCase().trim() === 'true';
}

// Overrides: solo para banderas sueltas que YA usan algunas instancias.
// (Las demás capacidades siguen al plan y, como el default es premium,
// las instancias actuales no pierden nada.)
const OVERRIDES = {
  cfdi: envBool('REACT_APP_FACTURACION'),
  // En Esencial la IA de menús viene apagada; se enciende por instancia con REACT_APP_IA_MENUS=true
  // (con cupo mensual, ver iaMenusLimite). En Avanzado/Premium ya está encendida por plan.
  iaMenus: envBool('REACT_APP_IA_MENUS'),
  // REACT_APP_DEPORTIVO es "ON salvo que diga false":
  deportivo:
    (process.env.REACT_APP_DEPORTIVO == null || process.env.REACT_APP_DEPORTIVO === '')
      ? undefined
      : String(process.env.REACT_APP_DEPORTIVO).toLowerCase().trim() !== 'false',
};

export function plan() {
  return PLAN;
}

export function puede(cap) {
  if (Object.prototype.hasOwnProperty.call(OVERRIDES, cap) && OVERRIDES[cap] !== undefined) {
    return OVERRIDES[cap];
  }
  return !!BASE[cap];
}

export function limitePacientes() {
  return BASE.pacientesMax; // 30 en Esencial, Infinity en Avanzado/Premium
}

export function creditoAretia() {
  return !!BASE.creditoAretia; // true solo en Esencial
}

// Cupo mensual de generaciones de IA de menús por plan (sin entrada = ilimitado).
const IA_LIMITE = { esencial: 35 };
export function iaMenusLimite() {
  const v = IA_LIMITE[PLAN];
  return (typeof v === 'number') ? v : Infinity;
}
