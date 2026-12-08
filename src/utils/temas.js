// Temas del sistema (opt-in por instancia con REACT_APP_TEMAS=true).
// 3 looks fijos; la nutriologa elige uno en Configuracion y se guarda en
// config/branding.tema (aplica a TODA la instancia: panel, portal y portada).
// Sin la bandera, nada cambia para las demas marcas.
export const TEMAS_ON = String(process.env.REACT_APP_TEMAS || '').toLowerCase() === 'true';
export const TEMA_DEFAULT = (process.env.REACT_APP_TEMA_DEFAULT || 'bosque');

export const TEMAS = {
  bosque: {
    nombre: 'Verde bosque', desc: 'Fondo verde oscuro, acento terracota.',
    swatch: '#0E482E', swatch2: '#C27A3C',
    vars: {
      '--dark': '#0E482E', '--pine': '#0E482E', '--gold': '#C27A3C', '--cream': '#ECE3D8',
      '--sage': '#A7C684', '--mint': '#A7C684', '--stone': '#8A8A8A', '--card': '#FFFFFF',
      '--border': '#E3E3E0', '--line': '#E3E3E0', '--line-soft': '#EDE6D9', '--ink': '#223A2C', '--danger': '#8B2F2F',
      '--on-accent': '#FFFFFF', '--nav-accent': '#F3C813', '--nav-active-bg': 'rgba(243,200,19,0.14)',
      '--avatar-bg': 'rgba(194,122,60,0.18)', '--warn-bg': 'rgba(194,122,60,0.18)', '--warn-fg': '#7a4a22',
      '--ok-bg': 'rgba(167,198,132,0.25)', '--ok-fg': '#2a4620', '--accent2-soft': 'rgba(167,198,132,0.22)',
      '--hover-soft': '#e3edd8', '--muted-bg': '#e8efe1',
    },
  },
  claro: {
    nombre: 'Verde claro', desc: 'Verde sage fresco, acento durazno.',
    swatch: '#5F8248', swatch2: '#E5AA7E',
    vars: {
      '--dark': '#5F8248', '--pine': '#5F8248', '--gold': '#E5AA7E', '--cream': '#EEF3E7',
      '--sage': '#A7C684', '--mint': '#A7C684', '--stone': '#7E8A74', '--card': '#FFFFFF',
      '--border': '#DDE6D2', '--line': '#DDE6D2', '--line-soft': '#E6EDDC', '--ink': '#2E4328', '--danger': '#8B2F2F',
      '--on-accent': '#3A2416', '--nav-accent': '#FFF0E2', '--nav-active-bg': 'rgba(229,170,126,0.26)',
      '--avatar-bg': 'rgba(229,170,126,0.20)', '--warn-bg': 'rgba(229,170,126,0.22)', '--warn-fg': '#7a4a22',
      '--ok-bg': 'rgba(167,198,132,0.28)', '--ok-fg': '#2a4620', '--accent2-soft': 'rgba(167,198,132,0.24)',
      '--hover-soft': '#e3edd8', '--muted-bg': '#e9efe0',
    },
  },
  gris: {
    nombre: 'Gris sobrio', desc: 'Neutro y elegante, minimo color.',
    swatch: '#353A3C', swatch2: '#728A7E',
    vars: {
      '--dark': '#353A3C', '--pine': '#353A3C', '--gold': '#728A7E', '--cream': '#F2F3F2',
      '--sage': '#AEBCB5', '--mint': '#AEBCB5', '--stone': '#8C9290', '--card': '#FFFFFF',
      '--border': '#E4E6E5', '--line': '#E4E6E5', '--line-soft': '#ECEEED', '--ink': '#2B2F31', '--danger': '#8B4A3F',
      '--on-accent': '#FFFFFF', '--nav-accent': '#FFFFFF', '--nav-active-bg': 'rgba(255,255,255,0.10)',
      '--avatar-bg': 'rgba(114,138,126,0.18)', '--warn-bg': 'rgba(140,146,144,0.18)', '--warn-fg': '#4a4f4d',
      '--ok-bg': 'rgba(114,138,126,0.22)', '--ok-fg': '#2b322e', '--accent2-soft': 'rgba(174,188,181,0.30)',
      '--hover-soft': '#e7eae8', '--muted-bg': '#eceeed',
    },
  },
  olivoNat: {
    nombre: 'Olivo', desc: 'Olivo oscuro con dorado champan (el actual).',
    swatch: '#3B3F2E', swatch2: '#BBA06A',
    vars: {
      '--dark': '#3B3F2E', '--pine': '#2E3222', '--gold': '#BBA06A', '--cream': '#EDE4D3',
      '--sage': '#9AA083', '--mint': '#F2EEE1', '--stone': '#857C66', '--card': '#FFFFFF',
      '--border': '#E2D9C7', '--line': '#DDD4C1', '--line-soft': '#EAE3D4', '--ink': '#2F3024', '--danger': '#C0492E',
      '--on-accent': '#2E2A1E', '--nav-accent': '#BBA06A', '--nav-active-bg': 'rgba(187,160,106,0.14)',
      '--avatar-bg': 'rgba(187,160,106,0.18)', '--warn-bg': 'rgba(187,160,106,0.18)', '--warn-fg': '#6e5a33',
      '--ok-bg': 'rgba(154,160,131,0.25)', '--ok-fg': '#2f3024', '--accent2-soft': 'rgba(154,160,131,0.22)',
      '--hover-soft': '#e9e2d3', '--muted-bg': '#ece4d4',
    },
  },
  negroNat: {
    nombre: 'Negro', desc: 'Fondo negro elegante con dorado.',
    swatch: '#141210', swatch2: '#C8AC6E',
    vars: {
      '--dark': '#141210', '--pine': '#0C0B0A', '--gold': '#C8AC6E', '--cream': '#EFE7DA',
      '--sage': '#9AA083', '--mint': '#EFE7DA', '--stone': '#9A948A', '--card': '#FFFFFF',
      '--border': '#E2DACB', '--line': '#E2DACB', '--line-soft': '#EDE6D9', '--ink': '#2B2824', '--danger': '#B0493A',
      '--on-accent': '#1A1510', '--nav-accent': '#C8AC6E', '--nav-active-bg': 'rgba(200,172,110,0.16)',
      '--avatar-bg': 'rgba(200,172,110,0.18)', '--warn-bg': 'rgba(200,172,110,0.18)', '--warn-fg': '#7a6433',
      '--ok-bg': 'rgba(154,160,131,0.22)', '--ok-fg': '#2f3024', '--accent2-soft': 'rgba(200,172,110,0.18)',
      '--hover-soft': '#efe7da', '--muted-bg': '#f1ebe0',
    },
  },
};

// Filtro por instancia: REACT_APP_TEMAS_KEYS = lista de temas a MOSTRAR en el selector
// (coma-separada). Sin la variable, se muestran todos. Permite que cada instancia tenga su set.
const _temasKeys = String(process.env.REACT_APP_TEMAS_KEYS || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
export const TEMAS_VISIBLES = (_temasKeys.length ? _temasKeys : ['bosque', 'claro', 'gris']).filter(function (k) { return !!TEMAS[k]; });

export function aplicarTema(key) {
  try {
    const t = TEMAS[key]; if (!t) return;
    const s = document.documentElement.style;
    Object.keys(t.vars).forEach((k) => s.setProperty(k, t.vars[k]));
  } catch (_) { /* sin DOM -> no-op */ }
}
