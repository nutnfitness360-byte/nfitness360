import React, { createContext, useContext, useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase/config';
import { TEMAS_ON, TEMA_DEFAULT, aplicarTema } from '../utils/temas';

// Colores base del sistema (coinciden con :root en styles.css).
// Los valores por defecto son los de Nfitness 360: así, si una instancia no
// define un color, se ve igual que siempre (Natalia intacta). Cada instancia
// (p. ej. Aretia) sobrescribe los que quiera en config/branding.
export const DEFAULT_COLORS = {
  cream: '#EEE4DA', gold: '#CDA788', sage: '#9AB9AD',
  stone: '#978C87', dark: '#1a1612', card: '#ffffff', border: '#e8ddd4',
  ink: '#36302B', mint: '#F4EBDF', danger: '#B0593F',
  line: '#E3D8CC', lineSoft: '#EFE7DD', pine: '#211C17',
};

const VARMAP = {
  cream: '--cream', gold: '--gold', sage: '--sage', stone: '--stone',
  dark: '--dark', card: '--card', border: '--border',
  ink: '--ink', mint: '--mint', danger: '--danger',
  line: '--line', lineSoft: '--line-soft', pine: '--pine',
};

// Marca por instancia vía variable de entorno: si REACT_APP_BRAND_COLORS trae un JSON de
// variables CSS (p. ej. {"--dark":"#32363a","--gold":"#ba007c"}), esos colores se vuelven la
// BASE (además del anti-destello que aplica App.js). Sin la variable, la base es la de Nfitness,
// así que Natalia y Aretia quedan EXACTAMENTE igual.
function _envBrandColors() {
  try {
    const raw = process.env.REACT_APP_BRAND_COLORS;
    if (!raw) return {};
    const css = JSON.parse(raw);
    const out = {};
    // %23 → # (los hex se guardan con %23 para que ningún importador de .env los trunque en el "#").
    Object.keys(VARMAP).forEach(k => { if (css[VARMAP[k]]) out[k] = String(css[VARMAP[k]]).replace(/%23/g, '#'); });
    return out;
  } catch (e) { return {}; }
}
// Paleta Aretia (idéntica a la que App.js aplica al instante: navy/ámbar). En instancias
// Aretia esta es la BASE del branding, para que el BrandingProvider NO la pise con la paleta
// cálida de Nfitness. Así la demo se ve con sus colores Aretia SIN depender de
// REACT_APP_BRAND_COLORS (esa variable apagaría el modo prueba: recorrido/aviso). Las
// instancias white-label (dominio propio) siguen partiendo de la base Nfitness.
const ARETIA_COLORS = {
  cream: '#F4F1EA', gold: '#E0913F', sage: '#7C9BBE', stone: '#64726B',
  dark: '#1E3A5F', card: '#ffffff', border: '#E4E1D8',
  line: '#CBD8E6', lineSoft: '#DDE7F1', pine: '#1E3A5F',
};
function _esAretiaBase() {
  try {
    const m = (process.env.REACT_APP_MARCA || '').toLowerCase();
    if (m) return m !== 'natalia';
    const h = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
    return h.indexOf('aretia') !== -1 || h.indexOf('sistemanutricio') !== -1;
  } catch (_) { return false; }
}
// Base por marca: Aretia parte de ARETIA_COLORS (ink/mint/danger caen a Nfitness, igual que hoy);
// el resto, de Nfitness. Encima se aplica REACT_APP_BRAND_COLORS si existe.
export const BASE_COLORS = { ...(_esAretiaBase() ? { ...DEFAULT_COLORS, ...ARETIA_COLORS } : DEFAULT_COLORS), ..._envBrandColors() };

// Tema del sistema (opt-in): aplica el tema por defecto al cargar (anti-destello).
if (TEMAS_ON) { try { aplicarTema(TEMA_DEFAULT); } catch (_) {} }

// Aplica un set de colores a las variables CSS de :root (recolorea la app en vivo).
export function aplicarColores(colors) {
  if (!colors) return;
  Object.keys(VARMAP).forEach(k => {
    if (colors[k]) document.documentElement.style.setProperty(VARMAP[k], colors[k]);
  });
  // Aretia (por dominio): pine/line/lineSoft en tonos fríos. El editor de marca NO expone estas
  // 3 llaves, así que sin esto los encabezados de tabla y bordes del Plan/Menús saldrían en el café
  // por defecto de Nfitness. Solo corre en el dominio de Aretia → Natalia queda EXACTAMENTE igual.
  try {
    const host = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
    if (host.indexOf('sistemanutricio') !== -1) {
      const s = document.documentElement.style;
      if (!colors.pine || colors.pine === DEFAULT_COLORS.pine) s.setProperty('--pine', '#1E3A5F');
      if (!colors.line || colors.line === DEFAULT_COLORS.line) s.setProperty('--line', '#CBD8E6');
      if (!colors.lineSoft || colors.lineSoft === DEFAULT_COLORS.lineSoft) s.setProperty('--line-soft', '#DDE7F1');
    }
  } catch (e) { /* sin dominio → sin override */ }
}

const BrandingContext = createContext({ logo: undefined, colors: DEFAULT_COLORS });
export const useBranding = () => useContext(BrandingContext);

export function BrandingProvider({ children }) {
  // logo: undefined = sin configurar (usa el logo por defecto) · '' = quitado · string = imagen cargada
  const [logo, setLogo] = useState(undefined);
  const [colors, setColors] = useState(BASE_COLORS);
  const [tema, setTemaState] = useState(TEMAS_ON ? TEMA_DEFAULT : null);

  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'config', 'branding'), snap => {
      const d = snap.exists() ? snap.data() : {};
      setLogo(Object.prototype.hasOwnProperty.call(d, 'logo') ? (d.logo || '') : undefined);
      const c = { ...BASE_COLORS, ...(d.colors || {}) };
      setColors(c);
      aplicarColores(c);
      if (TEMAS_ON) { const tk = d.tema || TEMA_DEFAULT; setTemaState(tk); aplicarTema(tk); }
    }, () => { /* sin acceso a la config → se usan los valores por defecto */ });
    return unsub;
  }, []);

  return (
    <BrandingContext.Provider value={{ logo, colors, tema }}>
      {children}
    </BrandingContext.Provider>
  );
}
