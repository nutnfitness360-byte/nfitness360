import React, { useState } from 'react';
import { auth, googleProvider, db } from '../firebase/config';
import {
  signInWithPopup, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  updateProfile, signOut, sendPasswordResetEmail, fetchSignInMethodsForEmail,
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { NUTRI_EMAIL, useAuth } from '../context/AuthContext';
import { useBranding } from '../context/BrandingContext';
import { LOGO_NUTRIALEGO_BLANCO } from '../report/logoNutriAleGo';
import { creditoAretia } from '../utils/plan';

// Detecta si la app se abrió DENTRO de otra app (WhatsApp, Instagram, Facebook,
// Messenger, etc.), es decir, un "navegador incrustado". Google bloquea el inicio
// de sesión con Google en estos navegadores, así que ahí guiamos al paciente a
// entrar con correo o a abrir la página en su navegador real.
const INCRUSTADO = (() => {
  try {
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    return ['WhatsApp', 'FBAN', 'FBAV', 'FB_IAB', 'Instagram', 'Line/', 'Messenger', 'Twitter', '; wv', 'GSA/'].some(r => ua.indexOf(r) !== -1);
  } catch (_) { return false; }
})();

async function esNutriAutorizada(email) {
  const e = (email || '').toLowerCase();
  if (e === NUTRI_EMAIL) return true;
  try {
    const snap = await getDoc(doc(db, 'autorizados', e));
    return snap.exists() && snap.data().rol === 'nutriologa';
  } catch (_) { return false; }
}

const MSG = {
  'auth/invalid-email': 'El correo no es válido.',
  'auth/wrong-password': 'La contraseña no es correcta.',
  'auth/weak-password': 'La contraseña debe tener al menos 6 caracteres.',
  'auth/popup-closed-by-user': 'Se cerró la ventana de Google.',
  'auth/operation-not-allowed': 'El acceso con correo no está habilitado. Avisa al administrador.',
  'auth/too-many-requests': 'Demasiados intentos. Espera un momento e inténtalo de nuevo.',
};
const traducir = (code) => MSG[code] || ('Ocurrió un error (' + code + ').');

// Códigos que pueden significar "la cuenta no existe" (Firebase a veces los
// enmascara como credencial inválida cuando la protección anti-enumeración
// está activada).
const POSIBLE_SIN_CUENTA = ['auth/user-not-found', 'auth/invalid-credential', 'auth/invalid-login-credentials'];

export default function LoginPage() {
  const [vista, setVista] = useState('inicio');     // inicio | acceso | email | crear | denegado
  const { logo } = useBranding();
  const { bloqueado } = useAuth();
  const logoSrc = (logo === undefined) ? (process.env.REACT_APP_LOGO_URL || '/logo.png') : logo;
  // Título de portada FIJO por instancia (no editable). Se decide por el dominio del
  // sitio: la instancia de venta (sistemanutricio...) muestra su propio texto; cualquier
  // otra instancia (la de Natalia) conserva el suyo. Así el código es compartido pero
  // cada sitio muestra lo que le toca, sin base de datos de por medio.
  // Marca por INSTANCIA: variable de entorno REACT_APP_MARCA → respaldo por dominio → Natalia.
  // El título/subtítulo de portada se pueden fijar por instancia con REACT_APP_PORTADA_*.
  // Natalia: sin variables y en su dominio → conserva EXACTAMENTE su portada.
  const host = (typeof window !== 'undefined' && window.location && window.location.hostname) || '';
  const _marca = (process.env.REACT_APP_MARCA || '').toLowerCase();
  const esSistemaNutricio = _marca ? (_marca !== 'natalia') : (host.indexOf('sistemanutricio') !== -1 || host.indexOf('aretia') !== -1);
  // Marca ARETIA en específico (excluye Fitmeal/Natalia): solo para mostrar su logo en la portada.
  // Nutri Ale Go vive en nutrialego.aretia.mx (contiene "aretia") pero NO es Aretia: tiene su propio logo.
  const esNutriAleGo = (host.indexOf('nutrialego') !== -1) || ((process.env.REACT_APP_MARCA_NOMBRE || '').toLowerCase() === 'nutri ale go');
  // Nataly Mendoza vive en natalymendoza.aretia.mx (contiene "aretia") pero NO es Aretia: usa su propia marca.
  const esNataly = (host.indexOf('natalymendoza') !== -1) || ((process.env.REACT_APP_MARCA_NOMBRE || '').toLowerCase() === 'nataly mendoza');
  const _brandNombreL = (process.env.REACT_APP_MARCA_NOMBRE || '').toLowerCase();
  // Instancia white-label con marca propia (BRAND_COLORS + nombre propio) NO es Aretia,
  // aunque viva en un subdominio *.aretia.mx (p. ej. Pau Quintero). Mismo criterio que los PDF.
  const esGenerica = (_marca === 'generica') || (!!process.env.REACT_APP_BRAND_COLORS && !!_brandNombreL && _brandNombreL !== 'aretia' && _brandNombreL !== 'fitmeal' && _brandNombreL !== 'nutri ale go');
  const esAretia = !esGenerica && !esNutriAleGo && !esNataly && ((host.indexOf('aretia') !== -1) || (host.indexOf('sistemanutricio') !== -1) || ((process.env.REACT_APP_MARCA_NOMBRE || '').toLowerCase() === 'aretia'));
  // Instancia GENÉRICA (nueva, sin código): logo claro por variable.
  const LOGO_CLARO = process.env.REACT_APP_LOGO_CLARO || '';
  const portadaTitulo = process.env.REACT_APP_PORTADA_TITULO || (esSistemaNutricio ? ('Bienvenido a ' + (process.env.REACT_APP_MARCA_NOMBRE || 'Aretia')) : 'Agenda tu cita con Natalia');
  const portadaSubtitulo = process.env.REACT_APP_PORTADA_SUBTITULO || (esSistemaNutricio
    ? 'Del plan al resultado: reserva tus consultas, confírmalas y da seguimiento a tu plan.'
    : 'Este es tu portal para reservar tus consultas, confirmarlas y dar seguimiento a tu plan.');
  // Lema opcional por instancia (frase de marca). Si REACT_APP_LEMA existe, se muestra
  // en la portada EN LUGAR del titulo. Fuente opcional REACT_APP_LEMA_FONT (p. ej. "Elyaris"):
  // se carga desde /<Fuente>.ttf en public/. Vacio en las demas instancias -> no cambia nada.
  const lema = (process.env.REACT_APP_LEMA || '').trim();
  const lemaFontName = (process.env.REACT_APP_LEMA_FONT || '').replace(/[^A-Za-z0-9 _-]/g, '').trim();
  const lemaFamily = lemaFontName ? ("'" + lemaFontName + "','Playfair Display',Georgia,serif") : "'Playfair Display',Georgia,serif";
  const [puerta, setPuerta] = useState('paciente'); // nutri | paciente
  const [email, setEmail] = useState('');
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [nombre, setNombre] = useState('');
  const [telefono, setTelefono] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [ofrecerCrear, setOfrecerCrear] = useState(false);
  const [resetMsg, setResetMsg] = useState('');
  const [metodos, setMetodos] = useState(null);   // proveedores del correo: ['google.com'] | ['password'] | [] | null

  const esNutriPuerta = puerta === 'nutri';
  const tituloPuerta = esNutriPuerta ? 'Panel de nutrición' : 'Portal del paciente';

  const abrir = (p) => { setPuerta(p); setError(''); setResetMsg(''); setMetodos(null); setEmail(''); setPass(''); setPass2(''); setNombre(''); setTelefono(''); setOfrecerCrear(false); setVista('acceso'); };
  const volverInicio = () => { setError(''); setResetMsg(''); setMetodos(null); setVista('inicio'); };

  // Detecta con qué método se registró el correo (Google vs contraseña) para guiar
  // al paciente y no pedirle una contraseña que no tiene. Requiere que la "protección
  // de enumeración" esté DESACTIVADA en Firebase; si está activada, Firebase devuelve
  // una lista vacía y simplemente no se muestra la pista (todo lo demás sigue igual).
  const revisarMetodos = async () => {
    const e = email.trim().toLowerCase();
    if (!e || e.indexOf('@') < 0) { setMetodos(null); return; }
    try { setMetodos(await fetchSignInMethodsForEmail(auth, e)); }
    catch (_) { setMetodos(null); }
  };
  const soloGoogle = Array.isArray(metodos) && metodos.indexOf('google.com') >= 0 && metodos.indexOf('password') < 0;

  // ---- Crear o restablecer contraseña por correo ----
  // Resuelve dos casos que hoy dejan atorado al paciente: (1) creó su cuenta con
  // Google y NO tiene contraseña; (2) olvidó su contraseña. En ambos, este correo
  // le permite fijar una contraseña y entrar con correo. Funciona aun con la
  // protección de enumeración activada (no revela si el correo existe).
  const recuperarContrasena = async () => {
    const e = email.trim().toLowerCase();
    if (!e || e.indexOf('@') < 0) { setError('Escribe tu correo arriba y vuelve a tocar “Crear o restablecer contraseña”.'); return; }
    setLoading(true); setError(''); setResetMsg(''); setOfrecerCrear(false);
    try {
      await sendPasswordResetEmail(auth, e);
    } catch (err) {
      if (err.code === 'auth/invalid-email') { setError('El correo no es válido.'); setLoading(false); return; }
      if (err.code === 'auth/too-many-requests') { setError('Demasiados intentos. Espera un momento e inténtalo de nuevo.'); setLoading(false); return; }
      if (POSIBLE_SIN_CUENTA.includes(err.code)) {
        // La cuenta NO existe (Firebase lo confirma con user-not-found cuando la protección
        // de enumeración está DESACTIVADA): no hay contraseña que restablecer y no se envió
        // ningún correo. En vez del mensaje de "te enviamos un correo", guiamos a CREAR la
        // cuenta aquí mismo, con la contraseña en pantalla y sin depender de ningún correo.
        setResetMsg('Este correo aún no tiene una cuenta. Crea tu contraseña aquí mismo con “Crear cuenta con este correo”.');
        setOfrecerCrear(true);
        setLoading(false);
        return;
      }
      // Otros errores (p. ej. con enumeración activada Firebase no revela si el correo existe):
      // se cae al mensaje genérico de éxito de abajo (comportamiento de siempre).
    }
    setResetMsg('Te enviamos un correo a ' + e + ' para crear o restablecer tu contraseña. Revisa tu bandeja (y la carpeta de spam), crea tu contraseña y regresa aquí a iniciar sesión.');
    setLoading(false);
  };

  // ---- Google ----
  const conGoogle = async () => {
    setLoading(true); setError('');
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      const correo = (cred.user.email || '').toLowerCase();
      if (esNutriPuerta && !(await esNutriAutorizada(correo))) {
        await signOut(auth);
        setVista('denegado');
      }
      // Si pasa, AuthContext detecta el rol y entra al panel que corresponde.
    } catch (e) {
      const fallaEntorno = ['auth/popup-blocked', 'auth/cancelled-popup-request', 'auth/web-storage-unsupported', 'auth/operation-not-supported-in-this-environment', 'auth/internal-error'].includes(e.code);
      if (INCRUSTADO || fallaEntorno) {
        setError('El acceso con Google no funciona dentro de apps como WhatsApp. Usa “Continuar con correo” aquí mismo, o abre esta página en tu navegador (Chrome o Safari).');
      } else {
        setError(traducir(e.code));
      }
    }
    setLoading(false);
  };

  // ---- Entrar con correo + contraseña ----
  const entrarConCorreo = async () => {
    const e = email.trim().toLowerCase();
    if (!e || e.indexOf('@') < 0) { setError('Escribe un correo válido.'); return; }
    if (!pass) { setError('Escribe tu contraseña.'); return; }
    setLoading(true); setError(''); setOfrecerCrear(false);
    try {
      const cred = await signInWithEmailAndPassword(auth, e, pass);
      if (esNutriPuerta && !(await esNutriAutorizada(cred.user.email))) {
        await signOut(auth); setVista('denegado');
      }
      // éxito → AuthContext entra al panel
    } catch (err) {
      if (err.code === 'auth/wrong-password') {
        setError('La contraseña no es correcta. Si la olvidaste, toca “Crear o restablecer contraseña”.');
      } else if (POSIBLE_SIN_CUENTA.includes(err.code)) {
        setError('No pudimos iniciar sesión. Si creaste tu cuenta con Google, regresa y usa “Continuar con Google”. Si olvidaste tu contraseña o nunca la creaste, toca “Crear o restablecer contraseña”.');
        setOfrecerCrear(true);
      } else {
        setError(traducir(err.code));
      }
    }
    setLoading(false);
  };

  // ---- Crear cuenta (solo si el correo es nuevo) ----
  const irACrear = () => { setError(''); setOfrecerCrear(false); setPass2(''); setNombre(''); setTelefono(''); setVista('crear'); };

  const crearCuenta = async () => {
    const e = email.trim().toLowerCase();
    const tel = String(telefono || '').replace(/\D/g, '');
    if (!e || e.indexOf('@') < 0) { setError('Escribe un correo válido.'); return; }
    if (!nombre.trim()) { setError('Escribe tu nombre.'); return; }
    if (tel.length !== 10) { setError('Escribe tu teléfono de contacto (10 dígitos).'); return; }
    if (pass.length < 6) { setError('La contraseña debe tener al menos 6 caracteres.'); return; }
    if (pass !== pass2) { setError('Las contraseñas no coinciden.'); return; }
    setLoading(true); setError('');
    try {
      const cred = await createUserWithEmailAndPassword(auth, e, pass);
      try { await updateProfile(cred.user, { displayName: nombre.trim() }); } catch (_) {}
      // Guardamos el teléfono en su registro de suscriptor (para que la nutrióloga lo tenga
      // desde el alta y se prellene al agendar). Es secundario: si falla, no bloquea el acceso.
      try { await setDoc(doc(db, 'suscriptores', e), { correo: e, nombre: nombre.trim(), telefono: telefono.trim() }, { merge: true }); } catch (_) {}
      // AuthContext entra al panel que corresponda.
    } catch (err) {
      if (err.code === 'auth/email-already-in-use') {
        setError('Ya tienes una cuenta con este correo. Escribe tu contraseña para entrar.');
        setVista('email'); setOfrecerCrear(false);
      } else {
        setError(traducir(err.code));
      }
    }
    setLoading(false);
  };

  // ===================== ESTILOS =====================
  const S = {
    wrap: { background: 'var(--dark)', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem', fontFamily: 'var(--font)' },
    box: { width: '100%', maxWidth: 380, textAlign: 'center' },
    logo: { height: 46, width: 'auto', objectFit: 'contain', marginBottom: 18 },
    hola: { fontSize: 14, color: 'var(--cream)', marginBottom: 22, opacity: 0.85 },
    cards: { display: 'flex', gap: 12 },
    card: { flex: 1, background: 'rgba(255,255,255,0.04)', border: '1px solid #4A423B', borderRadius: 14, padding: '22px 12px', cursor: 'pointer', color: '#fff' },
    cardTitle: { fontSize: 13.5, fontWeight: 700, marginTop: 10 },
    cardDesc: { fontSize: 10.5, color: '#B7ABA2', marginTop: 4, lineHeight: 1.4 },
    panel: { background: '#fff', borderRadius: 16, padding: '22px 20px', textAlign: 'left' },
    h3: { fontSize: 16, fontWeight: 700, color: 'var(--dark)', margin: '0 0 4px' },
    p: { fontSize: 11.5, color: 'var(--stone)', margin: '0 0 16px', lineHeight: 1.5 },
    btn: { width: '100%', boxSizing: 'border-box', borderRadius: 10, padding: 12, fontSize: 13, fontWeight: 600, fontFamily: 'var(--font)', cursor: 'pointer', border: 'none' },
    btnGoogle: { background: '#fff', border: '1px solid var(--border)', color: 'var(--dark)', marginBottom: 9 },
    btnDark: { background: 'var(--dark)', color: '#fff' },
    btnGhost: { background: 'transparent', border: '1px solid var(--border)', color: 'var(--stone)' },
    btnGold: { background: 'var(--gold)', color: '#fff', marginTop: 8 },
    lbl: { fontSize: 10, color: 'var(--stone)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.4px', margin: '0 0 4px', display: 'block' },
    inp: { width: '100%', boxSizing: 'border-box', border: '0.5px solid var(--border)', borderRadius: 9, padding: 10, fontSize: 13, fontFamily: 'var(--font)', color: 'var(--dark)', background: '#fff', marginBottom: 12 },
    err: { background: '#fbeae6', color: '#B0593F', fontSize: 11.5, padding: '9px 11px', borderRadius: 8, marginBottom: 12, lineHeight: 1.4 },
    ok: { background: '#E9F1ED', color: '#3E6B5B', fontSize: 11.5, padding: '9px 11px', borderRadius: 8, marginBottom: 12, lineHeight: 1.45 },
    linkBtn: { background: 'none', border: 'none', color: 'var(--gold)', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', padding: '10px 0 2px', fontFamily: 'var(--font)', width: '100%', textAlign: 'center' },
    googleHint: { fontSize: 11, color: 'var(--stone)', lineHeight: 1.45, marginTop: 6, textAlign: 'center' },
    aviso: { background: 'var(--aviso-bg, rgba(205,167,136,0.14))', border: '1px solid var(--gold)', color: 'var(--dark)', fontSize: 11.5, padding: '10px 12px', borderRadius: 9, marginBottom: 14, lineHeight: 1.5 },
    avisoT: { fontWeight: 700, display: 'block', marginBottom: 3 },
    orLbl: { fontSize: 10, color: 'var(--stone)', textAlign: 'center', margin: '12px 0 9px', letterSpacing: '0.4px' },
    hintMini: { fontSize: 10.5, color: 'var(--stone)', lineHeight: 1.45, marginTop: 8, textAlign: 'center' },
    back: { background: 'none', border: 'none', color: 'var(--stone)', fontSize: 12, fontWeight: 600, cursor: 'pointer', padding: 0, marginBottom: 14, fontFamily: 'var(--font)' },
    ico: { fontSize: 16, verticalAlign: '-3px', marginRight: 7 },
    // --- Pantalla de inicio (info + recuadros) ---
    landingBox: { width: '100%', maxWidth: 760 },
    grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(258px, 1fr))', gap: 30, alignItems: 'center' },
    lLogo: { height: 42, width: 'auto', objectFit: 'contain', marginBottom: 16 },
    lHead: { color: 'var(--cream)', fontSize: 23, fontWeight: 700, lineHeight: 1.2, textAlign: 'left' },
    lLema: { color: 'var(--cream)', fontSize: 30, fontWeight: 400, lineHeight: 1.22, textAlign: 'left', margin: '2px 0 0', fontFamily: lemaFamily },
    lSub: { color: '#B7ABA2', fontSize: 12.5, lineHeight: 1.55, margin: '12px 0 20px', textAlign: 'left', maxWidth: 300 },
    lStepsLbl: { color: 'var(--nav-accent)', fontSize: 9, fontWeight: 700, letterSpacing: '1.2px', marginBottom: 13, textAlign: 'left' },
    lStep: { display: 'flex', gap: 11, alignItems: 'flex-start', marginBottom: 13, textAlign: 'left' },
    lStepN: { minWidth: 22, height: 22, borderRadius: '50%', background: 'var(--gold)', color: 'var(--on-accent)', fontSize: 11, fontWeight: 700, lineHeight: '22px', textAlign: 'center' },
    lStepT: { color: 'var(--cream)', fontSize: 12.5, lineHeight: 1.4, paddingTop: 1 },
    rLbl: { color: '#8a7f76', fontSize: 10, fontWeight: 600, letterSpacing: '0.6px', marginBottom: 12, textTransform: 'uppercase', textAlign: 'left' },
    cardPat: { background: 'var(--card-hi, rgba(205,167,136,0.10))', border: '1.5px solid var(--gold)', borderRadius: 16, padding: '18px 16px', position: 'relative', marginBottom: 14, cursor: 'pointer' },
    cardNut: { background: 'rgba(255,255,255,0.03)', border: '1px solid #3a352f', borderRadius: 16, padding: '18px 16px', cursor: 'pointer' },
    badge: { position: 'absolute', top: -9, left: 18, background: 'var(--gold)', color: 'var(--on-accent)', fontSize: 8, fontWeight: 700, letterSpacing: '0.5px', padding: '2px 9px', borderRadius: 8 },
    cardRow: { display: 'flex', alignItems: 'center', gap: 13 },
    cTitle: { fontSize: 15, fontWeight: 700 },
    cDesc: { fontSize: 11, marginTop: 2 },
  };

  // ===================== PANTALLA 1: info + dos recuadros =====================
  const IconoPaciente = ({ color }) => (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.5"><path strokeLinecap="round" strokeLinejoin="round" d="M15.75 6a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0ZM4.5 20.25a7.5 7.5 0 0 1 15 0" /></svg>
  );
  const IconoNutri = ({ color }) => (
    <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.5"><path strokeLinecap="round" strokeLinejoin="round" d="M9 12.75 11.25 15 15 9.75m-3-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.249-8.25-3.285Z" /></svg>
  );
  const Chevron = ({ color }) => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" style={{ marginLeft: 'auto', flexShrink: 0 }}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
  );

  if (bloqueado) {
    return (
      <div style={{ position: 'fixed', inset: 0, background: '#262a2e', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 18, fontFamily: 'Montserrat, Arial, sans-serif', zIndex: 9999 }}>
        <div style={{ width: '100%', maxWidth: 400, background: '#32363a', border: '1px solid #44484d', borderRadius: 18, overflow: 'hidden', boxShadow: '0 24px 70px rgba(0,0,0,0.55)', textAlign: 'center' }}>
          <div style={{ height: 5, background: 'linear-gradient(90deg,#ba007c,#f5d92c)' }} />
          <div style={{ padding: '30px 26px 26px' }}>
            <div style={{ fontWeight: 800, fontSize: 26, color: '#E9E7EC', letterSpacing: 0.5 }}>Fit<span style={{ color: '#f5d92c' }}>meal</span></div>
            <div style={{ fontSize: 11, color: '#A9A4AE', letterSpacing: 2, textTransform: 'uppercase', marginBottom: 22 }}>Nutrition is simple</div>
            <div style={{ width: 58, height: 58, borderRadius: '50%', background: 'rgba(186,0,124,0.16)', border: '1px solid rgba(186,0,124,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#ba007c" strokeWidth="2" strokeLinecap="round"><rect x="3" y="11" width="18" height="11" rx="2" /><path d="M7 11V7a5 5 0 0110 0v4" /></svg>
            </div>
            <div style={{ fontSize: 18, fontWeight: 800, color: '#fff', marginBottom: 8 }}>Acceso no disponible</div>
            <div style={{ fontSize: 13.5, color: '#E9E7EC', lineHeight: 1.55, marginBottom: 18 }}>El acceso a esta cuenta está temporalmente deshabilitado. Por favor <b>contacta a soporte</b> para poder acceder.</div>
            <div style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid #44484d', borderRadius: 12, padding: '13px 14px', marginBottom: 20 }}>
              <div style={{ fontSize: 10.5, color: '#A9A4AE', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 }}>Soporte</div>
              <a href="mailto:contacto@aretia.mx" style={{ color: '#f5d92c', fontSize: 14, fontWeight: 700, textDecoration: 'none', display: 'block', marginBottom: 6 }}>contacto@aretia.mx</a>
              <a href="https://wa.me/525523008366" target="_blank" rel="noopener noreferrer" style={{ color: '#f5d92c', fontSize: 14, fontWeight: 700, textDecoration: 'none' }}>WhatsApp: 55 2300 8366</a>
            </div>
            <button onClick={() => window.location.reload()} style={{ width: '100%', background: '#ba007c', color: '#fff', border: 'none', borderRadius: 11, padding: 13, fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}>Entendido</button>
          </div>
        </div>
      </div>
    );
  }

  if (vista === 'inicio') {
    return (
      <div style={{ ...S.wrap, alignItems: 'flex-start', paddingTop: 'calc(env(safe-area-inset-top, 0px) + clamp(1.5rem, 5vh, 3.5rem))', paddingBottom: '2.5rem' }}>
        <div style={S.landingBox}>
          {lema && lemaFontName && (
            <style>{"@font-face{font-family:'" + lemaFontName + "';src:url('/" + lemaFontName + ".ttf') format('truetype');font-display:swap;}"}</style>
          )}
          <div style={S.grid2}>

            {/* Columna izquierda: mensaje + pasos */}
            <div>
              {/* Logo de portada: limitado por ALTO y ANCHO (sin deformar) venga de env o de config/branding.
                  Natalia/Aretia usan su alto de siempre (maxHeight) y su logo compacto no llega al tope de ancho;
                  un logo ANCHO (p. ej. Fitmeal) se topa en maxWidth y ya no se encima con la columna derecha. */}
              {LOGO_CLARO
                ? <img src={LOGO_CLARO} alt="" style={{ display: 'block', marginBottom: 16, height: 'auto', width: 'auto', maxHeight: 104, maxWidth: 300 }} />
                : esNutriAleGo
                ? <img src={LOGO_NUTRIALEGO_BLANCO} alt="Nutri Ale Go" style={{ display: 'block', marginBottom: 16, height: 'auto', width: 'auto', maxHeight: 104, maxWidth: 300 }} />
                : esAretia
                ? (
                  <svg width="72" height="72" viewBox="0 0 100 100" style={{ display: 'block', marginBottom: 16 }}>
                    <path d="M29 74 L50 30 L71 74" fill="none" stroke="#F4F1EA" strokeWidth="9" strokeLinejoin="miter" />
                    <path d="M40.5 50 L50 30 L59.5 50" fill="none" stroke="#E0913F" strokeWidth="9" strokeLinejoin="miter" />
                  </svg>
                )
                : (logoSrc ? <img src={logoSrc} alt="" style={{ ...S.lLogo, height: 'auto', width: 'auto', maxHeight: esSistemaNutricio ? 88 : S.lLogo.height, maxWidth: 260 }} /> : null)}
              {lema
                ? <div style={S.lLema}>{lema}</div>
                : <div style={S.lHead}>{portadaTitulo}</div>}
              <div style={S.lSub}>{portadaSubtitulo}</div>
              <div style={S.lStepsLbl}>CÓMO AGENDAR</div>
              <div style={S.lStep}>
                <div style={S.lStepN}>1</div>
                <div style={S.lStepT}>Entra al recuadro <b>Paciente</b> y crea tu cuenta o inicia sesión</div>
              </div>
              <div style={S.lStep}>
                <div style={S.lStepN}>2</div>
                <div style={S.lStepT}>Elige el día y la hora que prefieras en el calendario</div>
              </div>
              <div style={{ ...S.lStep, marginBottom: 0 }}>
                <div style={S.lStepN}>3</div>
                <div style={S.lStepT}>Recibe la confirmación de tu cita</div>
              </div>
            </div>

            {/* Columna derecha: los dos recuadros */}
            <div>
              <div style={S.rLbl}>¿Cómo deseas ingresar?</div>

              <div style={S.cardPat} onClick={() => abrir('paciente')}>
                <div style={S.badge}>EMPIEZA AQUÍ</div>
                <div style={S.cardRow}>
                  <IconoPaciente color="var(--gold)" />
                  <div>
                    <div style={{ ...S.cTitle, color: '#fff' }}>Paciente</div>
                    <div style={{ ...S.cDesc, color: '#B7ABA2' }}>Agenda y sigue tus consultas</div>
                  </div>
                  <Chevron color="var(--gold)" />
                </div>
              </div>

              <div style={S.cardNut} onClick={() => abrir('nutri')}>
                <div style={S.cardRow}>
                  <IconoNutri color="#7d7368" />
                  <div>
                    <div style={{ ...S.cTitle, color: '#C9BEB4' }}>Panel de nutrición</div>
                    <div style={{ ...S.cDesc, color: '#8a7f76' }}>Acceso profesional</div>
                  </div>
                  <Chevron color="#5f574f" />
                </div>
              </div>
            </div>

          </div>
        </div>
      </div>
    );
  }

  // ===================== VENTANILLA =====================
  const backHandler = () => {
    setError(''); setOfrecerCrear(false);
    if (vista === 'acceso') volverInicio();
    else if (vista === 'crear') setVista('email');
    else setVista('acceso');
  };

  return (
    <div style={S.wrap}>
      <div style={{ ...S.box, maxWidth: 340 }}>
        <div style={S.panel}>
          <button style={S.back} onClick={backHandler}>← Atrás</button>

          {vista === 'denegado' ? (
            <>
              <div style={S.h3}>Acceso no autorizado</div>
              <div style={S.err}>Este correo no está autorizado para el panel de nutrición.</div>
              <p style={S.p}>Si crees que es un error, contacta al administrador. Si eres paciente, regresa y entra por "Paciente".</p>
              <button style={{ ...S.btn, ...S.btnGhost }} onClick={volverInicio}>Volver al inicio</button>
            </>
          ) : (
            <>
              <div style={S.h3}>{tituloPuerta}</div>

              {vista === 'acceso' && (
                <>
                  <p style={S.p}>Elige cómo ingresar. Validaremos que tu correo tenga acceso.</p>
                  {INCRUSTADO && (
                    <div style={S.aviso}>
                      <span style={S.avisoT}>Abriste esta página dentro de una app (como WhatsApp).</span>
                      Entra con <b>“Continuar con correo”</b>, que funciona aquí sin problema. El acceso con Google no funciona dentro de estas apps; si lo prefieres, abre esta página en tu navegador (Chrome o Safari).
                    </div>
                  )}
                  {error && <div style={S.err}>{error}</div>}
                  <button style={{ ...S.btn, ...S.btnDark }} onClick={() => { setError(''); setVista('email'); }} disabled={loading}>
                    Continuar con correo
                  </button>
                  <div style={S.orLbl}>o</div>
                  <button style={{ ...S.btn, ...S.btnGoogle }} onClick={conGoogle} disabled={loading}>
                    <svg style={S.ico} width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1Z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"/><path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84Z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84C6.71 7.3 9.14 5.38 12 5.38Z"/></svg>
                    Continuar con Google
                  </button>
                  {INCRUSTADO && <div style={S.hintMini}>Si el botón de Google marca “Something went wrong”, abre esta página en tu navegador.</div>}
                  {!esNutriPuerta && (
                    <>
                      <div style={S.orLbl}>¿primera vez?</div>
                      <button style={{ ...S.btn, ...S.btnGold }} onClick={irACrear} disabled={loading}>
                        Crea tu cuenta
                      </button>
                    </>
                  )}
                </>
              )}

              {vista === 'email' && (
                <>
                  <p style={S.p}>Ingresa tu correo y contraseña.</p>
                  {error && <div style={S.err}>{error}</div>}
                  {resetMsg && <div style={S.ok}>{resetMsg}</div>}
                  {soloGoogle && !resetMsg && (
                    <div style={S.aviso}>
                      <span style={S.avisoT}>Esta cuenta se creó con Google.</span>
                      Entra con <b>“Continuar con Google”</b> (ábrela en Chrome o Safari si estás dentro de WhatsApp). Si prefieres una contraseña para entrar aquí mismo, toca <b>“Crear o restablecer contraseña”</b> abajo.
                      <button style={{ ...S.btn, ...S.btnGoogle, marginTop: 10, marginBottom: 0 }} onClick={conGoogle} disabled={loading}>
                        <svg style={S.ico} width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1Z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"/><path fill="#FBBC05" d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84Z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84C6.71 7.3 9.14 5.38 12 5.38Z"/></svg>
                        Continuar con Google
                      </button>
                    </div>
                  )}
                  <label style={S.lbl}>Correo electrónico</label>
                  <input style={S.inp} type="email" value={email} onChange={e => { setEmail(e.target.value); setOfrecerCrear(false); setResetMsg(''); setMetodos(null); }} onBlur={revisarMetodos} placeholder="correo@ejemplo.com" />
                  <label style={S.lbl}>Contraseña</label>
                  <input style={S.inp} type="password" value={pass} onChange={e => setPass(e.target.value)} placeholder="••••••••"
                    onKeyDown={e => { if (e.key === 'Enter') entrarConCorreo(); }} />
                  <button style={{ ...S.btn, ...S.btnDark }} onClick={entrarConCorreo} disabled={loading}>
                    {loading ? 'Entrando…' : 'Entrar'}
                  </button>
                  {ofrecerCrear && (
                    <button style={{ ...S.btn, ...S.btnGold }} onClick={irACrear} disabled={loading}>
                      Crear cuenta con este correo
                    </button>
                  )}
                  <button style={S.linkBtn} onClick={recuperarContrasena} disabled={loading}>
                    ¿Olvidaste tu contraseña? Crear o restablecer contraseña
                  </button>
                  <div style={S.googleHint}>¿Creaste tu cuenta con Google? Regresa y entra con <b>“Continuar con Google”</b>.</div>
                </>
              )}

              {vista === 'crear' && (
                <>
                  <p style={S.p}>Crea tu cuenta para reservar y dar seguimiento a tus consultas.</p>
                  {error && <div style={S.err}>{error}</div>}
                  <label style={S.lbl}>Correo electrónico</label>
                  <input style={S.inp} type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="correo@ejemplo.com" />
                  <label style={S.lbl}>Tu nombre</label>
                  <input style={S.inp} value={nombre} onChange={e => setNombre(e.target.value)} placeholder="Nombre y apellido" />
                  <label style={S.lbl}>Teléfono de contacto (WhatsApp)</label>
                  <input style={S.inp} value={telefono} inputMode="tel" autoComplete="tel"
                    onChange={e => setTelefono(e.target.value)} placeholder="10 dígitos" />
                  <label style={S.lbl}>Contraseña</label>
                  <input style={S.inp} type="password" value={pass} onChange={e => setPass(e.target.value)} placeholder="Mínimo 6 caracteres" />
                  <label style={S.lbl}>Confirmar contraseña</label>
                  <input style={S.inp} type="password" value={pass2} onChange={e => setPass2(e.target.value)} placeholder="Repite la contraseña"
                    onKeyDown={e => { if (e.key === 'Enter') crearCuenta(); }} />
                  <button style={{ ...S.btn, ...S.btnDark }} onClick={crearCuenta} disabled={loading}>
                    {loading ? 'Creando…' : 'Crear y entrar'}
                  </button>
                  <button style={S.linkBtn} onClick={() => { setError(''); setVista('acceso'); }} disabled={loading}>← Volver</button>
                </>
              )}
            </>
          )}
        </div>
      </div>
      {creditoAretia() && (
        <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, textAlign: 'center', fontSize: 11, color: 'rgba(255,255,255,0.72)', padding: '9px 0 12px', pointerEvents: 'none', zIndex: 5 }}>con tecnología de <b>Aretia</b></div>
      )}
    </div>
  );
}
