import React, { useState, useEffect, useRef, useCallback } from 'react';
import FechaInput from './FechaInput';
import { db } from '../firebase/config';
import { doc, onSnapshot, setDoc, updateDoc, getDoc } from 'firebase/firestore';
import { selloDueno, cargarPerfilPdf } from '../utils/multiTenant';
import { buildDeportivoHTML } from '../report/deportivoHTML';
import { calcularProtocolo, fmtMin } from '../utils/calcPlanDeportivo';
import HistoriaClinica from './HistoriaClinica';
import NotasSeguimiento from './Notasseguimiento';
import { puede, iaMenusLimite } from '../utils/plan';

/* ============================================================
   NFITNESS 360 — Plan deportivo (alto rendimiento)
   Etapa 1: captura + carga de imágenes por estación + guardado.
   El plan vive en su propia colección 'deportivo/{pacienteId}' para
   no inflar el expediente del paciente con las imágenes.
   La generación del PDF con el diseño de línea de tiempo va en Etapa 2.
   ============================================================ */

const MODALIDADES = ['Maratón', 'Medio maratón', '10K', '15K', '21K', 'Hyrox', 'Triatlón', 'Trail', 'Otro'];
const CAFEINA = ['', 'Sí', 'No'];

// La IA del plan deportivo comparte el mismo interruptor y cupo mensual que la IA de menús.
const IA_MENUS_ON = puede('iaMenus');
const IA_LIMITE = iaMenusLimite();
const IA_ILIMITADA = !Number.isFinite(IA_LIMITE);
const _numIA = (v) => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
function mesActualIA() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }

const nuevaEstacion = () => ({ punto: '', puntoSub: '', hidratacion: '', suplemento: '', marca: '', cantidad: '', cafeina: '', notas: '', img: '', esMeta: false, gapNota: '', gapImg: '' });
const nuevaDistancia = () => ({
  tipo: 'distancia', titulo: '', eje: 'km',
  cenaPrevia: '', cenaEquiv: '', electrolitos: false,
  preWorkout: '', bebida: '', hidratacion: '', nadaNuevo: false,
  hidrAntes: '', hidrDurante: '', hidrDespues: '', imgHidrAntes: '', imgHidrDurante: '', imgHidrDespues: '',
  rehidratar: '', reponer: '', reparar: '',
  estaciones: [nuevaEstacion()],
  post: '', notas: '',
});
const nuevaCarga = () => ({
  tipo: 'carga', dias: '2',
  comidas: {
    desayuno: { ind: 'Rico en carbohidratos 1–2 días previos (hot cakes, pan francés, huevo, jugo, bowl de fruta y yogur) para ir recargando el combustible. Bajo en proteína, grasa y verdura (fibra).', eq: '5 cereales / 2 proteínas / 1 fruta', img: '' },
    comida: { ind: 'Rica en carbohidratos (pasta, arroz, gohan, wrap, baguette), baja en proteína, sin mucha verdura ni fibra. No fritos, empanizados, irritantes ni crudos.', eq: '4-5 cereales / 3 proteínas / 1 grasa', img: '' },
    cena: { ind: 'Que siga rica en carbohidratos los días de carga. Evitar salsas picantes/cremosas, alcohol y frijoles.', eq: '5 cereales / 2 proteínas / 1 fruta', img: '' },
    snacks: { ind: 'Barritas de avena bajas en fibra, fruta, dátiles, pan con maní o cajeta.', eq: '', img: '' },
  },
  hidratacion: 'Mínimo 2 L de agua al día + tragos de electrolitos (Gatorade, Electrolit, Gatorlyte, Nuun) cada 15–20 min durante toda la carga.',
  evitar: 'Fritos, empanizados, irritantes, pescados o mariscos crudos, alcohol, salsas picantes o cremosas, frijoles.',
  notas: '',
});

// Comprime la imagen antes de guardarla. Conserva transparencia si es PNG/WebP.
const comprimirImagen = (file, max = 240) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      let w = img.width, h = img.height;
      if (w > h && w > max) { h = Math.round(h * max / w); w = max; }
      else if (h >= w && h > max) { w = Math.round(w * max / h); h = max; }
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const conAlfa = /png|webp/i.test(file.type || '');
      resolve(conAlfa ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = reject;
    img.src = reader.result;
  };
  reader.onerror = reject;
  reader.readAsDataURL(file);
});

const COMIDAS = [['desayuno', 'Desayuno'], ['comida', 'Comida'], ['cena', 'Cena'], ['snacks', 'Snacks']];

export default function PlanDeportivo({ patient, onBack, onGuardChange }) {
  const [comp, setComp] = useState({ nombre: '', modalidad: '', fecha: '', objetivo: '' });
  const [modOtro, setModOtro] = useState(false);   // "Otro" en Modalidad → permite escribirla
  const [paginas, setPaginas] = useState([]);
  const [status, setStatus] = useState('cargando'); // cargando | listo | guardando | guardado | error
  const [msg, setMsg] = useState('');
  const [dragIdx, setDragIdx] = useState(''); // "pIdx:eIdx" de la estación con drag encima
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfLink, setPdfLink] = useState('');
  const [prevBusy, setPrevBusy] = useState(false);
  const [banco, setBanco] = useState([]);      // banco de productos deportivos (public/productos-deportivos.json)
  const [verHistoria, setVerHistoria] = useState(false);
  const [verNotas, setVerNotas] = useState(false);
  // Consideraciones generales para la IA (igual que en menús) + cupo mensual compartido.
  const [consideracionGral, setConsideracionGral] = useState('');
  const [iaBusy, setIaBusy] = useState(false);
  const iaUsadaRef = useRef(false);
  const [iaUso, setIaUso] = useState(null);
  useEffect(() => {
    if (IA_ILIMITADA || !IA_MENUS_ON) return;
    let cancel = false;
    (async () => {
      try {
        const snap = await getDoc(doc(db, 'config', 'dashboard'));
        if (cancel || !snap.exists()) return;
        const im = (snap.data() || {}).iaMenus;
        if (im && typeof im === 'object') setIaUso({ mes: im.mes || '', usados: _numIA(im.usados) || 0 });
      } catch (_) { /* si no se puede leer, se asume 0 usados este mes */ }
    })();
    return () => { cancel = true; };
  }, []);
  const consumirIaSiCorresponde = async () => {
    if (!iaUsadaRef.current) return;
    iaUsadaRef.current = false;
    if (!IA_MENUS_ON || IA_ILIMITADA) return;
    const mes = mesActualIA();
    const base = (iaUso && iaUso.mes === mes) ? (_numIA(iaUso.usados) || 0) : 0;
    const nuevo = { mes, usados: base + 1 };
    setIaUso(nuevo);
    try { await setDoc(doc(db, 'config', 'dashboard'), { iaMenus: nuevo }, { merge: true }); } catch (_) { /* contador best-effort */ }
  };
  const _usadosMesIA = (iaUso && iaUso.mes === mesActualIA()) ? (_numIA(iaUso.usados) || 0) : 0;
  const iaRestantes = IA_ILIMITADA ? Infinity : Math.max(0, IA_LIMITE - _usadosMesIA);
  const iaDisponible = IA_MENUS_ON && (IA_ILIMITADA || iaRestantes > 0);
  const [calcMsg, setCalcMsg] = useState({});  // mensaje de la calculadora, por página
  const cargadoRef = useRef(false);
  const dirtyRef = useRef(false);

  // Carga inicial desde Firestore
  useEffect(() => {
    if (!patient || !patient.id) return;
    const unsub = onSnapshot(doc(db, 'deportivo', patient.id), snap => {
      if (!cargadoRef.current) {
        const d = snap.exists() ? snap.data() : {};
        setComp({ nombre: '', modalidad: '', fecha: '', objetivo: '', ...(d.competencia || {}) });
        const _m = ((d.competencia || {}).modalidad) || '';
        setModOtro(_m !== '' && !(MODALIDADES.includes(_m) && _m !== 'Otro'));
        setPaginas(Array.isArray(d.paginas) ? d.paginas : []);
        cargadoRef.current = true;
        setStatus('listo');
      }
    }, () => setStatus('listo'));
    return unsub;
  }, [patient]);

  const marcarSucio = () => { dirtyRef.current = true; if (status === 'guardado') setStatus('listo'); };

  // Aviso de salida con cambios sin guardar
  const requestExit = useCallback((proceed) => {
    const salir = typeof proceed === 'function' ? proceed : () => {};
    if (dirtyRef.current) {
      if (window.confirm('Tienes cambios sin guardar en el plan deportivo. ¿Salir de todos modos?')) salir();
    } else { salir(); }
  }, []);
  useEffect(() => {
    if (onGuardChange) onGuardChange(requestExit);
    return () => { if (onGuardChange) onGuardChange(null); };
  }, [onGuardChange, requestExit]);

  // Carga el banco de productos deportivos (una vez).
  useEffect(() => {
    let vivo = true;
    fetch('/productos-deportivos.json')
      .then(r => r.json())
      .then(j => { if (vivo) setBanco(Array.isArray(j) ? j : (j.productos || [])); })
      .catch(() => { if (vivo) setBanco([]); });
    return () => { vivo = false; };
  }, []);

  // ---- Helpers de edición ----
  const setCompCampo = (k, v) => { setComp(c => ({ ...c, [k]: v })); marcarSucio(); };
  const setPagina = (i, patch) => { setPaginas(ps => ps.map((p, k) => k === i ? { ...p, ...patch } : p)); marcarSucio(); };
  const addDistancia = () => { setPaginas(ps => [...ps, nuevaDistancia()]); marcarSucio(); };
  const addCarga = () => { setPaginas(ps => [...ps, nuevaCarga()]); marcarSucio(); };
  // Borra TODO lo que está en el editor y deja un plan nuevo en blanco (lo guardado NO se borra hasta dar Guardar).
  const nuevoPlan = () => {
    if (!window.confirm('Esto borra TODO el plan que ves en pantalla (competencia, distancias, estaciones, hidratación, etc.) y empieza uno nuevo en blanco. Lo que ya está guardado no se borra hasta que des Guardar. ¿Continuar?')) return;
    setComp({ nombre: '', modalidad: '', fecha: '', objetivo: '' });
    setModOtro(false);
    setPaginas([nuevaDistancia()]);
    setPdfLink(''); setMsg('Plan nuevo en blanco. Llénalo y dale Guardar.');
    marcarSucio();
  };
  const removePagina = (i) => {
    if (!window.confirm('¿Quitar esta página del plan?')) return;
    setPaginas(ps => ps.filter((_, k) => k !== i)); marcarSucio();
  };
  const moverPagina = (i, dir) => {
    setPaginas(ps => {
      const j = i + dir;
      if (j < 0 || j >= ps.length) return ps;
      const nx = ps.slice(); const t = nx[i]; nx[i] = nx[j]; nx[j] = t; return nx;
    });
    marcarSucio();
  };

  const setEstacion = (pi, ei, patch) => {
    setPaginas(ps => ps.map((p, k) => {
      if (k !== pi) return p;
      const est = (p.estaciones || []).map((e, m) => m === ei ? { ...e, ...patch } : e);
      return { ...p, estaciones: est };
    }));
    marcarSucio();
  };
  // Marca UNA estación como meta (bandera); desmarca las demás de esa página.
  const setMetaEstacion = (pi, ei, val) => {
    setPaginas(ps => ps.map((p, k) => k !== pi ? p : {
      ...p,
      estaciones: (p.estaciones || []).map((e, m) => ({ ...e, esMeta: val ? (m === ei) : (m === ei ? false : !!e.esMeta) }))
    }));
    marcarSucio();
  };
  const addEstacion = (pi) => { setPaginas(ps => ps.map((p, k) => k === pi ? { ...p, estaciones: [...(p.estaciones || []), nuevaEstacion()] } : p)); marcarSucio(); };
  const removeEstacion = (pi, ei) => {
    setPaginas(ps => ps.map((p, k) => {
      if (k !== pi) return p;
      const est = (p.estaciones || []).filter((_, m) => m !== ei);
      return { ...p, estaciones: est.length ? est : [nuevaEstacion()] };
    }));
    marcarSucio();
  };

  // ---- Calculadora de fueling: corre el motor y AUTOLLENA las estaciones (editables) ----
  const calcularEstaciones = (pi) => {
    const p = paginas[pi];
    if (!p) return;
    const sel = p.productosSel || [];
    // Por defecto el sistema usa TODO el banco; la selección es un filtro opcional.
    const prods = sel.length ? (banco || []).filter(x => sel.includes(x.id)) : (banco || []).slice();
    if (!prods.length) { setCalcMsg(m => ({ ...m, [pi]: 'No hay banco de productos disponible.' })); return; }
    const cfg = {
      carbos_toma: p.carbos_toma,
      duracion_min: p.duracion_min, distancia_km: p.distancia_km, ritmo_min_km: p.ritmo_min_km,
      modo: p.eje === 'tiempo' ? 'tiempo' : 'km',
      intervalo: p.intervalo,
      liquido_ml_h: p.liquido_ml_h, sodio_mg_h: p.sodio_mg_h,
      cafeina: p.cafeina ? { usar: true } : null,
    };
    const r = calcularProtocolo(cfg, prods);
    if (r.error) { setCalcMsg(m => ({ ...m, [pi]: r.error })); return; }
    const uniq = (a) => a.filter((v, i) => v && a.indexOf(v) === i);
    const tomas = (r.checkpoints || []).map(cp => {
      const objs = cp.productos.map(it => prods.find(x => x.id === it.id)).filter(Boolean);
      const cat = uniq(objs.map(o => o.cat || ''));                                         // categoría(s) reales
      const mt = uniq(objs.map(o => (o.marca && o.marca !== '—') ? o.marca : (o.cat || ''))); // marca si hay; si no, el tipo
      const km = cp.km != null ? ('km ' + cp.km) : '';
      const t = cp.minuto != null ? fmtMin(cp.minuto) : '';
      const prim = objs[0];
      return {
        punto: km || t, puntoSub: km ? t : '',
        hidratacion: cp.liquido_ml ? (cp.liquido_ml + ' ml') : '',
        suplemento: cat.join(' + '),
        marca: mt.join(' + '),
        cantidad: cp.productos.map(x => x.cant + '× ' + x.nombre).join(' + ') + (cp.carbos_real ? ' · ' + cp.carbos_real + ' g' : ''),
        cafeina: cp.cafeina ? 'Sí' : '',
        notas: '', img: (prim && prim.img) || '',
      };
    });
    // Círculo de salida (0) y de meta (bandera), como en la referencia. Editables.
    const salida = { punto: '0', puntoSub: 'salida', hidratacion: (p.bebida || ''), suplemento: '', marca: '', cantidad: '', cafeina: '', notas: '', img: '' };
    const metaPunto = p.eje === 'km'
      ? (p.distancia_km ? (p.distancia_km + 'K') : (p.titulo || 'Meta'))
      : (r.resumen && r.resumen.duracion_min ? fmtMin(r.resumen.duracion_min) : (p.titulo || 'Meta'));
    const meta = { punto: metaPunto, puntoSub: '', hidratacion: '', suplemento: '', marca: '', cantidad: '', cafeina: '', notas: '', img: '', esMeta: true };
    setPagina(pi, { estaciones: [salida, ...tomas, meta] });
    const s = r.resumen;
    const cargar = (s.productos || []).map(x => x.unidades + '× ' + x.nombre).join(', ');
    setCalcMsg(m => ({ ...m, [pi]:
      `${s.n_checkpoints} tomas · ${s.carbos_toma} g por toma · total ${s.carbos_total} g` +
      (s.carbos_h_equiv != null ? ` · ≈ ${s.carbos_h_equiv} g/h` : '') +
      (cargar ? ' · Cargar: ' + cargar : '') +
      (r.avisos && r.avisos.length ? ' · ⚠ ' + r.avisos.join(' | ') : '') }));
  };

  // Igual que "Generar con IA" en menús: arma la propuesta base determinista y luego la
  // ajusta con IA honrando las consideraciones generales. Se descuenta 1 uso al guardar.
  const calcularEstacionesIA = async (pi) => {
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    if (!url) { setCalcMsg(m => ({ ...m, [pi]: 'Falta configurar REACT_APP_APPSCRIPT_URL en Vercel.' })); return; }
    const p = paginas[pi];
    if (!p) return;
    const sel = p.productosSel || [];
    const prods = sel.length ? (banco || []).filter(x => sel.includes(x.id)) : (banco || []).slice();
    if (!prods.length) { setCalcMsg(m => ({ ...m, [pi]: 'No hay banco de productos disponible.' })); return; }
    const cfg = {
      carbos_toma: p.carbos_toma,
      duracion_min: p.duracion_min, distancia_km: p.distancia_km, ritmo_min_km: p.ritmo_min_km,
      modo: p.eje === 'tiempo' ? 'tiempo' : 'km',
      intervalo: p.intervalo,
      liquido_ml_h: p.liquido_ml_h, sodio_mg_h: p.sodio_mg_h,
      cafeina: p.cafeina ? { usar: true } : null,
    };
    const r = calcularProtocolo(cfg, prods);
    if (r.error) { setCalcMsg(m => ({ ...m, [pi]: r.error })); return; }
    const uniq = (a) => a.filter((v, i) => v && a.indexOf(v) === i);
    const tomas = (r.checkpoints || []).map(cp => {
      const objs = cp.productos.map(it => prods.find(x => x.id === it.id)).filter(Boolean);
      const cat = uniq(objs.map(o => o.cat || ''));
      const mt = uniq(objs.map(o => (o.marca && o.marca !== '—') ? o.marca : (o.cat || '')));
      const km = cp.km != null ? ('km ' + cp.km) : '';
      const t = cp.minuto != null ? fmtMin(cp.minuto) : '';
      const prim = objs[0];
      return {
        punto: km || t, puntoSub: km ? t : '',
        hidratacion: cp.liquido_ml ? (cp.liquido_ml + ' ml') : '',
        suplemento: cat.join(' + '), marca: mt.join(' + '),
        cantidad: cp.productos.map(x => x.cant + '× ' + x.nombre).join(' + ') + (cp.carbos_real ? ' · ' + cp.carbos_real + ' g' : ''),
        cafeina: cp.cafeina ? 'Sí' : '', notas: '', img: (prim && prim.img) || '',
      };
    });
    const salida = { punto: '0', puntoSub: 'salida', hidratacion: (p.bebida || ''), suplemento: '', marca: '', cantidad: '', cafeina: '', notas: '', img: '' };
    const metaPunto = p.eje === 'km' ? (p.distancia_km ? (p.distancia_km + 'K') : (p.titulo || 'Meta')) : (r.resumen && r.resumen.duracion_min ? fmtMin(r.resumen.duracion_min) : (p.titulo || 'Meta'));
    const meta = { punto: metaPunto, puntoSub: '', hidratacion: '', suplemento: '', marca: '', cantidad: '', cafeina: '', notas: '', img: '', esMeta: true };
    const estacionesBase = [salida, ...tomas, meta];
    setIaBusy(true);
    setCalcMsg(m => ({ ...m, [pi]: 'Ajustando con IA…' }));
    try {
      const perfil = { objetivo: patient.objetivo || '', gustos: ((patient.historia && patient.historia.dietetica && patient.historia.dietetica.leGusta) || '').trim(), alergias: ((patient.historia && patient.historia.dietetica && patient.historia.dietetica.alergias) || '').trim() };
      const bancoIA = prods.map(x => ({ id: x.id, nombre: x.nombre, cat: x.cat || '', marca: x.marca || '', carbos_g: x.carbos_g, cafeina_mg: x.cafeina_mg || 0 }));
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'generarFuelingIA', competencia: { titulo: p.titulo || comp.nombre || '', modalidad: comp.modalidad || '', eje: p.eje, duracion_min: p.duracion_min || '', distancia_km: p.distancia_km || '', intervalo: p.intervalo || '', carbos_toma: p.carbos_toma || '' }, consideraciones: (consideracionGral || '').trim(), perfil, banco: bancoIA, estaciones: estacionesBase.map(e => ({ punto: e.punto, puntoSub: e.puntoSub, hidratacion: e.hidratacion, suplemento: e.suplemento, marca: e.marca, cantidad: e.cantidad, cafeina: e.cafeina, notas: e.notas })) }),
        redirect: 'follow',
      });
      let data; try { data = JSON.parse(await res.text()); } catch (_) { data = { ok: false, error: 'Respuesta no válida del servidor.' }; }
      if (!data || !data.ok) throw new Error((data && data.error) || 'La IA no respondió.');
      const estIA = (data.estaciones || []).map((e, i) => ({ ...(estacionesBase[i] || nuevaEstacion()), ...e, img: (estacionesBase[i] && estacionesBase[i].img) || '' }));
      setPagina(pi, { estaciones: estIA.length ? estIA : estacionesBase });
      iaUsadaRef.current = true;
      setCalcMsg(m => ({ ...m, [pi]: 'Propuesta ajustada con IA ✦ — revisa y edita. Se descuenta 1 uso al guardar.' }));
    } catch (e) {
      setPagina(pi, { estaciones: estacionesBase });
      setCalcMsg(m => ({ ...m, [pi]: 'No se pudo ajustar con IA (' + (e && e.message ? e.message : 'error') + '). Dejé la propuesta base; edítala a mano.' }));
    } finally {
      setIaBusy(false);
    }
  };

  const cargarImagen = async (pi, ei, file) => {
    if (!file || !/^image\//.test(file.type || '')) { setMsg('Ese archivo no es una imagen.'); return; }
    try {
      const dataUrl = await comprimirImagen(file);
      setEstacion(pi, ei, { img: dataUrl });
      setMsg('');
    } catch (e) { setMsg('No se pudo cargar la imagen.'); }
  };

  const cargarImagenPagina = async (pi, key, file) => {
    if (!file || !/^image\//.test(file.type || '')) { setMsg('Ese archivo no es una imagen.'); return; }
    try { const dataUrl = await comprimirImagen(file); setPagina(pi, { [key]: dataUrl }); setMsg(''); }
    catch (e) { setMsg('No se pudo cargar la imagen.'); }
  };
  const cargarImagenEstKey = async (pi, ei, key, file) => {
    if (!file || !/^image\//.test(file.type || '')) { setMsg('Ese archivo no es una imagen.'); return; }
    try { const dataUrl = await comprimirImagen(file); setEstacion(pi, ei, { [key]: dataUrl }); setMsg(''); }
    catch (e) { setMsg('No se pudo cargar la imagen.'); }
  };

  const cargarImagenComida = async (pi, key, file) => {
    if (!file || !/^image\//.test(file.type || '')) { setMsg('Ese archivo no es una imagen.'); return; }
    try {
      const dataUrl = await comprimirImagen(file);
      setComida(pi, key, 'img', dataUrl);
      setMsg('');
    } catch (e) { setMsg('No se pudo cargar la imagen.'); }
  };

  const setComida = (pi, key, campo, v) => {
    setPaginas(ps => ps.map((p, k) => {
      if (k !== pi) return p;
      const comidas = { ...(p.comidas || {}) };
      comidas[key] = { ...(comidas[key] || {}), [campo]: v };
      return { ...p, comidas };
    }));
    marcarSucio();
  };

  const guardar = async () => {
    setStatus('guardando'); setMsg('');
    try {
      await setDoc(doc(db, 'deportivo', patient.id), {
        competencia: comp, paginas, actualizado: Date.now(),
        ...selloDueno(patient && patient.nutriDueno),
      });
      dirtyRef.current = false;
      await consumirIaSiCorresponde();
      setStatus('guardado');
      setMsg('Plan deportivo guardado.');
    } catch (e) {
      setStatus('error');
      // El error más común aquí sería exceder el tamaño del documento por muchas imágenes.
      setMsg('No se pudo guardar: ' + (e && e.message ? e.message : 'error') + ' — si tienes muchas imágenes, quita algunas o usa fotos más ligeras.');
    }
  };

  const generarPDF = async () => {
    if (!paginas.length) { setMsg('Agrega al menos una página antes de generar el PDF.'); return; }
    const url = process.env.REACT_APP_APPSCRIPT_URL;
    if (!url) { setMsg('Falta configurar REACT_APP_APPSCRIPT_URL en Vercel.'); return; }
    setPdfBusy(true); setPdfLink(''); setMsg('Guardando y generando el PDF…');
    try {
      // Guarda primero para no perder cambios.
      await setDoc(doc(db, 'deportivo', patient.id), { competencia: comp, paginas, actualizado: Date.now(), ...selloDueno(patient && patient.nutriDueno) });
      dirtyRef.current = false;
      await consumirIaSiCorresponde();

      const perfil = await cargarPerfilPdf(db, patient && patient.nutriDueno);
      const html = buildDeportivoHTML({ comp, paginas, perfil, patientName: patient.nombre || '' });
      const fechaTxt = new Date().toLocaleDateString('es-MX').replace(/\//g, '-');
      const filename = 'Plan deportivo ' + String(patient.nombre || 'paciente').trim() + ' ' + fechaTxt + '.pdf';
      const res = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'saveDeportivo', marca: (process.env.REACT_APP_MARCA || (typeof window !== 'undefined' && /aretia|sistemanutricio/i.test(window.location.hostname) ? 'aretia' : '')),patient: patient.nombre, correo: (patient.correo || ''), filename, html }),
        redirect: 'follow',
      });
      let data; try { data = JSON.parse(await res.text()); } catch (_) { data = { ok: false, error: 'Respuesta no válida del servidor.' }; }
      if (data.ok && data.link) {
        setPdfLink(data.link);
        setMsg('PDF generado y guardado en Drive.');
        // Registra el enlace en el paciente para tenerlo a la mano.
        try {
          const nuevo = { nombre: filename.replace(/\.pdf$/i, ''), fecha: new Date().toISOString().slice(0, 10), link: data.link };
          await updateDoc(doc(db, 'pacientes', patient.id), { planesDeportivos: [...(patient.planesDeportivos || []), nuevo] });
        } catch (_) { /* secundario */ }
      } else {
        setMsg('No se pudo generar el PDF: ' + (data.error || 'error del servidor.'));
      }
    } catch (e) {
      setMsg('No se pudo generar el PDF: ' + (e && e.message ? e.message : 'error'));
    } finally {
      setPdfBusy(false);
    }
  };

  // Vista previa: muestra cómo le llegaría el plan al paciente (mismo HTML del PDF). No guarda ni envía nada.
  const vistaPrevia = async () => {
    if (!paginas.length) { setMsg('Agrega al menos una página para ver la vista previa.'); return; }
    const w = window.open('', '_blank');   // se abre dentro del clic para evitar el bloqueo de ventanas emergentes
    if (!w) { setMsg('Permite las ventanas emergentes de este sitio para ver la vista previa.'); return; }
    try {
      w.document.write('<!doctype html><meta charset="utf-8"><title>Vista previa</title><p style="font-family:sans-serif;color:#555;padding:24px">Preparando la vista previa\u2026</p>');
      setPrevBusy(true);
      const perfil = await cargarPerfilPdf(db, patient && patient.nutriDueno);
      const html = buildDeportivoHTML({ comp, paginas, perfil, patientName: patient.nombre || '' });
      w.document.open(); w.document.write(html); w.document.close();
      try { w.document.title = 'Vista previa \u2014 ' + (patient.nombre || 'Plan deportivo'); } catch (_) {}
      setMsg('Vista previa abierta: as\u00ed le llegar\u00eda al paciente. No se envi\u00f3 nada.');
    } catch (e) {
      try { w.close(); } catch (_) {}
      setMsg('No se pudo abrir la vista previa: ' + (e && e.message ? e.message : 'error'));
    } finally {
      setPrevBusy(false);
    }
  };

  if (status === 'cargando') {
    return <div style={S.wrap}><div style={S.note}>Cargando plan deportivo…</div></div>;
  }

  return (
    <div style={S.wrap}>
      <button style={S.back} onClick={() => requestExit(onBack)}>← {patient.nombre || 'Atrás'}</button>

      <div style={S.eyebrow}>PLAN DEPORTIVO</div>
      <h2 style={S.h2}>Alto rendimiento</h2>
      <div style={S.note}>Captura el plan de la competencia. Agrega una página por cada distancia y las de carga de carbohidratos que necesite el paciente; todas se unirán en un solo PDF.</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '10px 0 4px' }}>
        <button style={S.chip} onClick={() => setVerHistoria(true)}>Ver historia clínica</button>
        <button style={S.chip} onClick={() => setVerNotas(true)}>Ver notas de seguimiento</button>
      </div>
      {iaDisponible && (
        <div style={{ margin: '12px 0 4px' }}>
          <div style={{ ...S.label, marginBottom: 4 }}>Consideraciones para la IA (opcional, aplican a todo el plan)</div>
          <textarea
            style={{ ...S.input, minHeight: 60, resize: 'vertical', width: '100%', boxSizing: 'border-box' }}
            value={consideracionGral}
            onChange={e => setConsideracionGral(e.target.value)}
            placeholder="Ej.: paciente no tolera geles, preferir fruta y papilla · clima caluroso, subir líquido y sodio · sin cafeína después del km 30 · estómago sensible, dosis pequeñas y frecuentes…"
          />
          <div style={{ fontSize: 11.5, color: 'var(--stone)', marginTop: 4 }}>Se toman en cuenta al pulsar <b>Ajustar con IA ✦</b> en la calculadora de cada distancia.{!IA_ILIMITADA ? ' Te quedan ' + iaRestantes + ' de ' + IA_LIMITE + ' usos de IA este mes.' : ''}</div>
        </div>
      )}

      {/* 1 · Datos de la competencia */}
      <div style={S.card}>
        <div style={S.secTitle}>1 · Datos de la competencia</div>
        <div style={S.grid}>
          <Field label="Nombre de la competencia">
            <input style={S.input} value={comp.nombre} onChange={e => setCompCampo('nombre', e.target.value)} placeholder="Athens Marathon" />
          </Field>
          <Field label="Modalidad">
            <select style={S.input} value={modOtro ? 'Otro' : (MODALIDADES.includes(comp.modalidad) ? comp.modalidad : '')}
              onChange={e => { const v = e.target.value; if (v === 'Otro') { setModOtro(true); setCompCampo('modalidad', ''); } else { setModOtro(false); setCompCampo('modalidad', v); } }}>
              <option value="">—</option>
              {MODALIDADES.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
          {modOtro && (
            <Field label="¿Cuál modalidad?">
              <input style={S.input} value={comp.modalidad} onChange={e => setCompCampo('modalidad', e.target.value)} placeholder="IRONMAN 70.3" />
            </Field>
          )}
          <Field label="Fecha">
            <FechaInput style={S.input} value={comp.fecha} onChange={(iso) => setCompCampo('fecha', iso)} />
          </Field>
          <Field label="Objetivo">
            <input style={S.input} value={comp.objetivo} onChange={e => setCompCampo('objetivo', e.target.value)} placeholder="Rendimiento deportivo" />
          </Field>
        </div>
      </div>

      {/* 2 · Páginas del plan */}
      <div style={S.secTitle2}>2 · Páginas del plan</div>

      {paginas.length === 0 && (
        <div style={{ ...S.card, textAlign: 'center', color: 'var(--stone)', fontSize: 13 }}>
          Aún no hay páginas. Agrega una distancia o una carga de carbohidratos.
        </div>
      )}

      {paginas.map((p, pi) => (
        <div key={pi} style={S.card}>
          <div style={S.pagHead}>
            <div style={S.pagTitle}>{p.tipo === 'distancia' ? 'Página · Distancia' : 'Página · Carga de carbohidratos'}</div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <button style={S.iconBtn} title="Subir" onClick={() => moverPagina(pi, -1)}>↑</button>
              <button style={S.iconBtn} title="Bajar" onClick={() => moverPagina(pi, 1)}>↓</button>
              <button style={S.rm} title="Quitar página" onClick={() => removePagina(pi)}>×</button>
            </div>
          </div>

          {p.tipo === 'distancia' ? (
            <>
              <div style={S.grid}>
                <Field label="Distancia (título)">
                  <input style={S.input} value={p.titulo} onChange={e => setPagina(pi, { titulo: e.target.value })} placeholder="16K" />
                </Field>
                <Field label="Eje de la línea de tiempo">
                  <div style={{ display: 'flex', gap: 6 }}>
                    <Chip on={p.eje === 'km'} onClick={() => setPagina(pi, { eje: 'km' })}>Por kilómetros</Chip>
                    <Chip on={p.eje === 'tiempo'} onClick={() => setPagina(pi, { eje: 'tiempo' })}>Por tiempo</Chip>
                  </div>
                </Field>
              </div>

              {/* Calculadora de fueling (motor): autollena las estaciones */}
              <CalculadoraFueling p={p} pi={pi} banco={banco} setPagina={setPagina} onCalcular={() => calcularEstaciones(pi)} onCalcularIA={() => calcularEstacionesIA(pi)} iaDisponible={iaDisponible} iaBusy={iaBusy} msg={calcMsg[pi]} />

              <div style={S.grid}>
                <Field label="Cena previa (PM)" full>
                  <textarea style={S.area} rows={2} value={p.cenaPrevia} onChange={e => setPagina(pi, { cenaPrevia: e.target.value })} placeholder="Rica en carbos, sin grasa, poca verdura y proteína…" />
                </Field>
                <Field label="Equivalencias (cena)" full>
                  <input style={S.input} value={p.cenaEquiv || ''} onChange={e => setPagina(pi, { cenaEquiv: e.target.value })} placeholder="Ej. 5 cereales · 2 proteínas · 1 fruta" />
                </Field>
              </div>
              <label style={S.check}>
                <input type="checkbox" checked={!!p.electrolitos} onChange={e => setPagina(pi, { electrolitos: e.target.checked })} /> Incluir electrolitos en la cena previa
              </label>

              <div style={S.grid}>
                <Field label="Pre-workout (AM)"><input style={S.input} value={p.preWorkout} onChange={e => setPagina(pi, { preWorkout: e.target.value })} placeholder="Rompe ayuno…" /></Field>
                <Field label="Bebida previa"><input style={S.input} value={p.bebida} onChange={e => setPagina(pi, { bebida: e.target.value })} placeholder="Tragos de electrolito" /></Field>
                <Field label="Regla de hidratación"><input style={S.input} value={p.hidratacion} onChange={e => setPagina(pi, { hidratacion: e.target.value })} placeholder="Cada 15-20 min" /></Field>
              </div>
              <label style={S.check}>
                <input type="checkbox" checked={!!p.nadaNuevo} onChange={e => setPagina(pi, { nadaNuevo: e.target.checked })} /> Mostrar aviso <b>&nbsp;“NADA NUEVO”</b>&nbsp; en esta página
              </label>

              {/* Hidratación: antes / durante / después, con imagen (PDF dashboard) */}
              <div style={S.subTitle}>Hidratación (antes · durante · después)</div>
              {[
                { lbl: 'Antes', tk: 'hidrAntes', ik: 'imgHidrAntes', ph: 'Qué y cuánto antes de arrancar' },
                { lbl: 'Durante', tk: 'hidrDurante', ik: 'imgHidrDurante', ph: 'Cada cuánto y cuánto en ruta' },
                { lbl: 'Después', tk: 'hidrDespues', ik: 'imgHidrDespues', ph: 'Reposición al terminar' },
              ].map(h => (
                <div key={h.tk} style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <div style={{ flex: '0 0 70px', fontSize: 12, fontWeight: 700, color: 'var(--stone)' }}>{h.lbl}</div>
                  {p[h.ik] ? (
                    <div style={{ position: 'relative' }}>
                      <img src={p[h.ik]} alt={h.lbl} style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 8, border: '0.5px solid var(--border)' }} />
                      <button style={S.thumbX} title="Quitar imagen" onClick={() => setPagina(pi, { [h.ik]: '' })}>×</button>
                    </div>
                  ) : (
                    <label style={{ width: 56, height: 56, border: '1px dashed var(--gold)', borderRadius: 8, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0, fontSize: 18, color: 'var(--stone)' }}>
                      <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => cargarImagenPagina(pi, h.ik, e.target.files && e.target.files[0])} />＋
                    </label>
                  )}
                  <input style={{ ...S.input, flex: 1 }} value={p[h.tk]} onChange={e => setPagina(pi, { [h.tk]: e.target.value })} placeholder={h.ph} />
                </div>
              ))}

              {/* Recuperación: las 3 R's */}
              <div style={S.subTitle}>Recuperación · las 3 R's</div>
              <div style={S.grid}>
                <Field label="Rehidratar"><input style={S.input} value={p.rehidratar} onChange={e => setPagina(pi, { rehidratar: e.target.value })} placeholder="Agua + electrolitos…" /></Field>
                <Field label="Reponer"><input style={S.input} value={p.reponer} onChange={e => setPagina(pi, { reponer: e.target.value })} placeholder="Carbohidratos…" /></Field>
                <Field label="Reparar"><input style={S.input} value={p.reparar} onChange={e => setPagina(pi, { reparar: e.target.value })} placeholder="Proteína…" /></Field>
              </div>

              {/* Estaciones */}
              <div style={S.subTitle}>Estaciones (durante)</div>
              {(p.estaciones || []).map((est, ei) => (
                <div key={ei} style={S.estCard}>
                  <div style={S.estGrid}>
                    <Field label={p.eje === 'km' ? 'Punto (km)' : 'Punto (tiempo)'}><input style={S.input} value={est.punto} onChange={e => setEstacion(pi, ei, { punto: e.target.value })} placeholder={p.eje === 'km' ? '6K' : '30min'} /></Field>
                    <Field label="Hidratación"><input style={S.input} value={est.hidratacion} onChange={e => setEstacion(pi, ei, { hidratacion: e.target.value })} placeholder="150ml agua + 150ml bebida" /></Field>
                    <Field label="Elegir del banco"><select style={S.input} value="" onChange={e => { const _p = (banco || []).find(x => x.id === e.target.value); if (_p) setEstacion(pi, ei, { suplemento: _p.cat || '', marca: (_p.marca && _p.marca !== '—') ? _p.marca : (_p.cat || ''), cantidad: '1× ' + _p.nombre, img: _p.img || '' }); }}>
                      <option value="">Elegir producto…</option>
                      {CAT_ORDER.filter(c => (banco || []).some(x => (x.cat || 'Natural') === c)).map(c => (
                        <optgroup key={c} label={CAT_LABEL[c] || c}>
                          {(banco || []).filter(x => (x.cat || 'Natural') === c).map(x => <option key={x.id} value={x.id}>{x.nombre}{x.carbos_g != null ? ' · ' + x.carbos_g + 'g' : ''}</option>)}
                        </optgroup>
                      ))}
                    </select></Field>
                    <Field label="Suplemento/alimento"><input style={S.input} value={est.suplemento} onChange={e => setEstacion(pi, ei, { suplemento: e.target.value })} placeholder="Gel / Papilla / Fruta…" /></Field>
                    <Field label="Marca o tipo"><input style={S.input} value={est.marca} onChange={e => setEstacion(pi, ei, { marca: e.target.value })} placeholder="GU / Fruta / Natural…" /></Field>
                    <Field label="Cantidad"><input style={S.input} value={est.cantidad} onChange={e => setEstacion(pi, ei, { cantidad: e.target.value })} placeholder="1 gel / 6-8 gomitas" /></Field>
                    <Field label="Cafeína">
                      <select style={S.input} value={est.cafeina} onChange={e => setEstacion(pi, ei, { cafeina: e.target.value })}>
                        {CAFEINA.map(c => <option key={c} value={c}>{c || '—'}</option>)}
                      </select>
                    </Field>
                  </div>
                  <Field label="Notas" full><input style={S.input} value={est.notas} onChange={e => setEstacion(pi, ei, { notas: e.target.value })} placeholder="5 min antes de empezar, etc." /></Field>
                  <label style={{ ...S.check, marginTop: 6 }}>
                    <input type="checkbox" checked={!!est.esMeta} onChange={e => setMetaEstacion(pi, ei, e.target.checked)} /> 🏁 Esta estación es la <b>&nbsp;meta&nbsp;</b> (aquí va la bandera)
                  </label>

                  {/* Imagen del producto: arrastrar o cargar */}
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
                    {est.img ? (
                      <div style={{ position: 'relative' }}>
                        <img src={est.img} alt="producto" style={S.thumb} />
                        <button style={S.thumbX} title="Quitar imagen" onClick={() => setEstacion(pi, ei, { img: '' })}>×</button>
                      </div>
                    ) : (
                      <label
                        style={{ ...S.drop, ...(dragIdx === pi + ':' + ei ? S.dropOver : {}) }}
                        onDragOver={e => { e.preventDefault(); if (dragIdx !== pi + ':' + ei) setDragIdx(pi + ':' + ei); }}
                        onDragLeave={() => setDragIdx('')}
                        onDrop={e => { e.preventDefault(); setDragIdx(''); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; cargarImagen(pi, ei, f); }}
                      >
                        <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => cargarImagen(pi, ei, e.target.files && e.target.files[0])} />
                        <span style={{ fontSize: 11.5, color: 'var(--stone)', textAlign: 'center', lineHeight: 1.4 }}>Arrastra o haz clic para cargar la imagen del producto</span>
                      </label>
                    )}
                    <div style={{ flex: 1, minWidth: 160, fontSize: 11, color: 'var(--stone)', lineHeight: 1.5 }}>
                      Ideal: PNG con fondo transparente. El sistema encuadra la imagen a un tamaño uniforme para la línea de tiempo.
                    </div>
                    <button style={S.rmLine} onClick={() => removeEstacion(pi, ei)}>Quitar estación</button>
                  </div>
                  {ei < (p.estaciones || []).length - 1 && (
                    <div style={{ marginTop: 8, borderTop: '1px dashed var(--border)', paddingTop: 8 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--stone)', marginBottom: 6 }}>Entre esta estación y la siguiente (opcional)</div>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
                        {est.gapImg ? (
                          <div style={{ position: 'relative' }}>
                            <img src={est.gapImg} alt="entre estaciones" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 8, border: '0.5px solid var(--border)' }} />
                            <button style={S.thumbX} title="Quitar imagen" onClick={() => setEstacion(pi, ei, { gapImg: '' })}>×</button>
                          </div>
                        ) : (
                          <label style={{ width: 56, height: 56, border: '1px dashed var(--gold)', borderRadius: 8, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0, fontSize: 18, color: 'var(--stone)' }}>
                            <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => cargarImagenEstKey(pi, ei, 'gapImg', e.target.files && e.target.files[0])} />＋
                          </label>
                        )}
                        <input style={{ ...S.input, flex: 1, minWidth: 180 }} value={est.gapNota || ''} onChange={e => setEstacion(pi, ei, { gapNota: e.target.value })} placeholder="Nota libre que va en el hueco (opcional)" />
                      </div>
                    </div>
                  )}
                </div>
              ))}
              <button style={S.addChip} onClick={() => addEstacion(pi)}>＋ Agregar estación</button>

              <div style={S.grid}>
                <Field label="Post (recuperación)" full><textarea style={S.area} rows={2} value={p.post} onChange={e => setPagina(pi, { post: e.target.value })} placeholder="Comida completa + hidratación…" /></Field>
              </div>
              <div style={S.grid}>
                <Field label="Notas de la página" full><textarea style={S.area} rows={2} value={p.notas} onChange={e => setPagina(pi, { notas: e.target.value })} placeholder="Lleva un gel extra…" /></Field>
              </div>
            </>
          ) : (
            <>
              <div style={S.grid}>
                <Field label="Días de carga">
                  <select style={S.input} value={p.dias} onChange={e => setPagina(pi, { dias: e.target.value })}>
                    <option value="1">1 día</option>
                    <option value="2">2 días</option>
                    <option value="3">3 días</option>
                  </select>
                </Field>
              </div>
              {COMIDAS.map(([key, label]) => (
                <div key={key} style={S.estCard}>
                  <div style={S.subTitle2}>{label}</div>
                  <Field label="Indicaciones" full><textarea style={S.area} rows={2} value={(p.comidas && p.comidas[key] && p.comidas[key].ind) || ''} onChange={e => setComida(pi, key, 'ind', e.target.value)} placeholder="Rico en carbohidratos, baja proteína…" /></Field>
                  <Field label="Equivalencias" full><input style={S.input} value={(p.comidas && p.comidas[key] && p.comidas[key].eq) || ''} onChange={e => setComida(pi, key, 'eq', e.target.value)} placeholder="5 cereales / 2 proteínas / 1 fruta" /></Field>
                  <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginTop: 8, flexWrap: 'wrap' }}>
                    {(p.comidas && p.comidas[key] && p.comidas[key].img) ? (
                      <div style={{ position: 'relative' }}>
                        <img src={p.comidas[key].img} alt={label} style={S.thumb} />
                        <button style={S.thumbX} title="Quitar imagen" onClick={() => setComida(pi, key, 'img', '')}>×</button>
                      </div>
                    ) : (
                      <label
                        style={{ ...S.drop, ...(dragIdx === 'c' + pi + ':' + key ? S.dropOver : {}) }}
                        onDragOver={e => { e.preventDefault(); if (dragIdx !== 'c' + pi + ':' + key) setDragIdx('c' + pi + ':' + key); }}
                        onDragLeave={() => setDragIdx('')}
                        onDrop={e => { e.preventDefault(); setDragIdx(''); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; cargarImagenComida(pi, key, f); }}
                      >
                        <input type="file" accept="image/*" style={{ display: 'none' }} onChange={e => cargarImagenComida(pi, key, e.target.files && e.target.files[0])} />
                        <span style={{ fontSize: 11.5, color: 'var(--stone)', textAlign: 'center', lineHeight: 1.4 }}>Arrastra o haz clic para cargar la foto del platillo</span>
                      </label>
                    )}
                    <div style={{ flex: 1, minWidth: 160, fontSize: 11, color: 'var(--stone)', lineHeight: 1.5 }}>
                      Opcional. Aparecerá en la burbuja de {label.toLowerCase()} del diagrama de carga.
                    </div>
                  </div>
                </div>
              ))}
              <div style={S.grid}>
                <Field label="Hidratación" full><input style={S.input} value={p.hidratacion} onChange={e => setPagina(pi, { hidratacion: e.target.value })} placeholder="Mínimo 2L de agua + electrolitos…" /></Field>
              </div>
              <div style={S.grid}>
                <Field label="Qué evitar" full><textarea style={S.area} rows={2} value={p.evitar} onChange={e => setPagina(pi, { evitar: e.target.value })} placeholder="Frituras, irritantes, alcohol, frijoles…" /></Field>
              </div>
              <div style={S.grid}>
                <Field label="Notas de la página" full><textarea style={S.area} rows={2} value={p.notas} onChange={e => setPagina(pi, { notas: e.target.value })} /></Field>
              </div>
            </>
          )}
        </div>
      ))}

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 6, marginBottom: 14 }}>
        <button style={S.addBtn} onClick={addDistancia}>＋ Distancia</button>
        <button style={S.addBtn} onClick={addCarga}>＋ Carga de carbos</button>
        <button style={{ ...S.addBtn, borderColor: 'var(--danger)', color: 'var(--danger)' }} onClick={nuevoPlan} title="Borra lo que está en pantalla y empieza un plan nuevo en blanco">↺ Borrar todo / Nuevo</button>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <button style={S.saveBtn} onClick={guardar} disabled={status === 'guardando'}>
          {status === 'guardando' ? 'Guardando…' : 'Guardar plan deportivo'}
        </button>
        <button style={S.prevBtn} onClick={vistaPrevia} disabled={prevBusy || pdfBusy || status === 'guardando'}>
          {prevBusy ? 'Abriendo\u2026' : '\uD83D\uDC41 Vista previa'}
        </button>
        <button style={S.pdfBtn} onClick={generarPDF} disabled={pdfBusy || status === 'guardando'}>
          {pdfBusy ? 'Generando…' : 'Generar PDF'}
        </button>
        {pdfLink && <a href={pdfLink} target="_blank" rel="noreferrer" style={S.pdfLink}>Abrir PDF ↗</a>}
        {msg && <span style={{ fontSize: 12.5, color: status === 'error' ? 'var(--danger)' : 'var(--stone)' }}>{msg}</span>}
      </div>

      <button style={{ ...S.back, marginTop: 18 }} onClick={() => requestExit(onBack)}>← Atrás</button>

      {verNotas && (
        <NotasSeguimiento notas={patient.bitacora} nombre={patient.nombre} onClose={() => setVerNotas(false)} closeBtnStyle={S.chip} />
      )}
      {verHistoria && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1000, display: 'flex', justifyContent: 'flex-end' }}>
          <div onClick={() => setVerHistoria(false)} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)' }} />
          <div style={{ position: 'relative', width: 'min(640px, 94vw)', height: '100%', background: 'var(--bg)', boxShadow: '-10px 0 30px rgba(0,0,0,0.22)', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 16px', borderBottom: '1px solid var(--border)', flexShrink: 0, background: 'var(--card)' }}>
              <span style={{ fontWeight: 700, color: 'var(--dark)', fontSize: 14 }}>Historia clínica · {patient.nombre || ''} <span style={{ fontWeight: 400, color: 'var(--stone)', fontSize: 12 }}>(solo lectura)</span></span>
              <button style={S.chip} onClick={() => setVerHistoria(false)}>Cerrar ✕</button>
            </div>
            <div style={{ flex: 1, overflow: 'auto', WebkitOverflowScrolling: 'touch' }}>
              <HistoriaClinica initial={patient.historia} codigo={patient.codigo} readOnly onBack={() => setVerHistoria(false)} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, children, full }) {
  return (
    <div style={{ gridColumn: full ? '1 / -1' : 'auto' }}>
      <div style={S.label}>{label}</div>
      {children}
    </div>
  );
}
function Chip({ on, onClick, children }) {
  return <button type="button" onClick={onClick} style={{ ...S.chip, ...(on ? S.chipOn : {}) }}>{children}</button>;
}

const DIALES = [15, 20, 25, 30, 40];
const CAT_LABEL = { Gel: 'Geles', Gomita: 'Gomitas deportivas', Barra: 'Barras / waffles', Golosina: 'Golosinas', Bebida: 'Bebidas', Papilla: 'Papilla / pouch', Fruta: 'Fruta', Natural: 'Comida natural' };
const CAT_ORDER = ['Gel', 'Gomita', 'Barra', 'Golosina', 'Bebida', 'Papilla', 'Fruta', 'Natural'];

// Panel de la calculadora de fueling dentro de cada página de distancia.
function CalculadoraFueling({ p, pi, banco, setPagina, onCalcular, onCalcularIA, iaDisponible, iaBusy, msg }) {
  const [dialOtroSel, setDialOtroSel] = useState(false);   // "Otro…" elegido en el dial
  const dialEsCustom = p.carbos_toma != null && p.carbos_toma !== '' && !DIALES.includes(Number(p.carbos_toma));
  const dialOtro = dialOtroSel || dialEsCustom;            // mostrar el campo libre si está elegido o ya hay valor libre
  const todos = (banco || []).map(x => x.id);
  // Por defecto (productosSel sin definir) se consideran TODOS seleccionados.
  const sel = p.productosSel == null ? todos : p.productosSel;
  const toggle = (id) => {
    const base = p.productosSel == null ? todos : p.productosSel;
    setPagina(pi, { productosSel: base.includes(id) ? base.filter(x => x !== id) : [...base, id] });
  };
  const porCat = {};
  (banco || []).forEach(x => { const c = x.cat || 'Otro'; (porCat[c] = porCat[c] || []).push(x); });
  const cats = CAT_ORDER.filter(c => porCat[c]).concat(Object.keys(porCat).filter(c => !CAT_ORDER.includes(c)));
  return (
    <div style={{ background: '#fff', border: '1px dashed var(--gold)', borderRadius: 10, padding: '12px 12px', margin: '2px 0 12px' }}>
      <div style={S.subTitle2}>⚡ Calculadora de fueling (opcional)</div>
      <div style={S.estGrid}>
        <Field label="Carbohidratos por toma (g)">
          <select style={S.input} value={dialOtro ? 'otro' : String(p.carbos_toma != null && p.carbos_toma !== '' && DIALES.includes(Number(p.carbos_toma)) ? Number(p.carbos_toma) : 25)}
            onChange={e => { const v = e.target.value; if (v === 'otro') { setDialOtroSel(true); setPagina(pi, { carbos_toma: '' }); } else { setDialOtroSel(false); setPagina(pi, { carbos_toma: Number(v) }); } }}>
            {DIALES.map(v => <option key={v} value={v}>{v} g</option>)}
            <option value="otro">Otro…</option>
          </select>
        </Field>
        {dialOtro && <Field label="g por toma (libre)"><input style={S.input} inputMode="numeric" value={p.carbos_toma} onChange={e => setPagina(pi, { carbos_toma: e.target.value })} placeholder="g" /></Field>}
        <Field label={p.eje === 'km' ? 'Cada cuántos km' : 'Cada cuántos min'}>
          <input style={S.input} inputMode="numeric" value={p.intervalo || ''} onChange={e => setPagina(pi, { intervalo: e.target.value })} placeholder={p.eje === 'km' ? '5' : '30'} />
        </Field>
      </div>
      <div style={S.estGrid}>
        <Field label="Duración (min)"><input style={S.input} inputMode="numeric" value={p.duracion_min || ''} onChange={e => setPagina(pi, { duracion_min: e.target.value })} placeholder="o usa distancia + ritmo" /></Field>
        <Field label="Distancia (km)"><input style={S.input} inputMode="decimal" value={p.distancia_km || ''} onChange={e => setPagina(pi, { distancia_km: e.target.value })} placeholder="21" /></Field>
        <Field label="Ritmo (min/km)"><input style={S.input} inputMode="decimal" value={p.ritmo_min_km || ''} onChange={e => setPagina(pi, { ritmo_min_km: e.target.value })} placeholder="6" /></Field>
      </div>
      <div style={S.estGrid}>
        <Field label="Líquido / hora (ml, opc.)"><input style={S.input} inputMode="numeric" value={p.liquido_ml_h || ''} onChange={e => setPagina(pi, { liquido_ml_h: e.target.value })} placeholder="600" /></Field>
        <Field label="Sodio / hora (mg, opc.)"><input style={S.input} inputMode="numeric" value={p.sodio_mg_h || ''} onChange={e => setPagina(pi, { sodio_mg_h: e.target.value })} placeholder="500" /></Field>
        <Field label="Cafeína">
          <label style={{ ...S.check, margin: '6px 0 0' }}><input type="checkbox" checked={!!p.cafeina} onChange={e => setPagina(pi, { cafeina: e.target.checked })} /> Sugerir en la 2ª mitad</label>
        </Field>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
        <div style={{ ...S.label, margin: 0, maxWidth: '60%' }}>El sistema arma la propuesta solo con <b>todos</b> estos alimentos. Quita los que no apliquen o deja solo algunos (opcional):</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" style={{ ...S.chip, padding: '5px 10px', fontSize: 11.5 }} onClick={() => setPagina(pi, { productosSel: todos })}>Todos</button>
          <button type="button" style={{ ...S.chip, padding: '5px 10px', fontSize: 11.5 }} onClick={() => setPagina(pi, { productosSel: [] })}>Ninguno</button>
        </div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        {cats.map(c => (
          <div key={c}>
            <div style={{ fontSize: 10.5, color: 'var(--stone)', fontWeight: 700, textTransform: 'uppercase', marginBottom: 3 }}>{CAT_LABEL[c] || c}</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {porCat[c].map(x => (
                <button key={x.id} type="button" onClick={() => toggle(x.id)} style={{ ...S.chip, ...(sel.includes(x.id) ? S.chipOn : {}), padding: '5px 10px', fontSize: 11.5 }}>
                  {x.nombre} <span style={{ opacity: 0.7 }}>{x.carbos_g}g{x.cafeina_mg ? ' ☕' : ''}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        {(!banco || !banco.length) && <div style={{ fontSize: 11.5, color: 'var(--stone)' }}>Banco de productos no disponible (revisa que public/productos-deportivos.json exista).</div>}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10, flexWrap: 'wrap' }}>
        <button type="button" style={S.saveBtn} onClick={onCalcular}>⚡ Calcular estaciones</button>
        {iaDisponible && <button type="button" style={{ ...S.saveBtn, background: 'var(--dark)', opacity: iaBusy ? 0.6 : 1 }} onClick={onCalcularIA} disabled={iaBusy}>{iaBusy ? 'Ajustando…' : 'Ajustar con IA ✦'}</button>}
        {msg && <span style={{ fontSize: 11.5, color: 'var(--stone)', lineHeight: 1.4 }}>{msg}</span>}
      </div>
      <div style={{ fontSize: 10.5, color: 'var(--stone)', marginTop: 6 }}>Al calcular se llenan las estaciones de abajo con una propuesta; puedes editarlas a mano.</div>
    </div>
  );
}

const S = {
  wrap: { maxWidth: 900, margin: '0 auto', padding: '4px 2px 40px', fontFamily: 'var(--font)' },
  back: { background: '#fff', border: '0.5px solid var(--border)', color: 'var(--dark)', fontFamily: 'var(--font)', fontSize: 13, fontWeight: 600, cursor: 'pointer', padding: '7px 14px', borderRadius: 8, marginBottom: 14 },
  eyebrow: { fontSize: 11, letterSpacing: 1.5, color: 'var(--gold)', fontWeight: 700 },
  h2: { fontSize: 24, fontWeight: 700, color: 'var(--dark)', margin: '2px 0 6px' },
  note: { fontSize: 12, color: 'var(--stone)', marginBottom: 16, lineHeight: 1.5 },
  card: { background: 'var(--card)', border: '0.5px solid var(--border)', borderRadius: 12, padding: '16px 16px', marginBottom: 14 },
  secTitle: { fontSize: 11, letterSpacing: 1, color: 'var(--gold)', fontWeight: 700, marginBottom: 12, textTransform: 'uppercase' },
  secTitle2: { fontSize: 11, letterSpacing: 1, color: 'var(--gold)', fontWeight: 700, margin: '4px 0 12px', textTransform: 'uppercase' },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 12, marginBottom: 4 },
  label: { fontSize: 11, color: 'var(--stone)', marginBottom: 4 },
  input: { width: '100%', padding: '8px 10px', fontSize: 13, border: '0.5px solid var(--border)', borderRadius: 8, background: '#fff', color: 'var(--dark)', fontFamily: 'inherit', boxSizing: 'border-box' },
  area: { width: '100%', padding: '8px 10px', fontSize: 13, border: '0.5px solid var(--border)', borderRadius: 8, background: '#fff', color: 'var(--dark)', fontFamily: 'inherit', boxSizing: 'border-box', resize: 'vertical' },
  check: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--dark)', margin: '8px 0 10px', cursor: 'pointer' },
  pagHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12, paddingBottom: 10, borderBottom: '0.5px solid var(--border)' },
  pagTitle: { fontSize: 14, fontWeight: 700, color: 'var(--dark)' },
  subTitle: { fontSize: 12, fontWeight: 700, color: 'var(--dark)', margin: '10px 0 8px' },
  subTitle2: { fontSize: 12, fontWeight: 700, color: 'var(--gold)', marginBottom: 8 },
  estCard: { background: 'var(--mint)', border: '0.5px solid var(--border)', borderRadius: 10, padding: '12px 12px', marginBottom: 10 },
  estGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 4 },
  chip: { background: 'var(--mint)', border: '0.5px solid var(--border)', color: 'var(--dark)', borderRadius: 999, padding: '7px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'var(--font)' },
  chipOn: { background: 'var(--gold)', color: '#fff', borderColor: 'var(--gold)' },
  addChip: { background: '#fff', border: '1px dashed var(--gold)', color: 'var(--gold)', borderRadius: 999, padding: '7px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'var(--font)', marginTop: 2, marginBottom: 6 },
  addBtn: { background: '#fff', border: '1px dashed var(--gold)', color: 'var(--gold)', borderRadius: 8, padding: '9px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' },
  saveBtn: { background: 'var(--gold)', color: '#fff', border: 'none', padding: '11px 20px', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' },
  pdfBtn: { background: '#fff', color: 'var(--gold)', border: '1px solid var(--gold)', padding: '11px 20px', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' },
  prevBtn: { background: '#fff', color: 'var(--dark)', border: '1px solid var(--border)', padding: '11px 20px', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'var(--font)' },
  pdfLink: { fontSize: 13, fontWeight: 700, color: 'var(--gold)', textDecoration: 'none' },
  iconBtn: { background: '#fff', border: '0.5px solid var(--border)', color: 'var(--dark)', borderRadius: 7, width: 28, height: 28, fontSize: 13, cursor: 'pointer', lineHeight: 1 },
  rm: { background: 'transparent', border: 'none', color: 'var(--stone)', fontSize: 20, cursor: 'pointer', lineHeight: 1, padding: '0 4px' },
  rmLine: { background: 'transparent', border: 'none', color: 'var(--danger)', fontSize: 11.5, fontWeight: 600, cursor: 'pointer', padding: 0, alignSelf: 'center' },
  drop: { width: 120, height: 120, border: '1px dashed var(--gold)', borderRadius: 10, background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 8, cursor: 'pointer', flexShrink: 0 },
  dropOver: { background: 'var(--mint)', borderStyle: 'solid' },
  thumb: { width: 120, height: 120, objectFit: 'contain', border: '0.5px solid var(--border)', borderRadius: 10, background: '#fff' },
  thumbX: { position: 'absolute', top: -8, right: -8, width: 22, height: 22, borderRadius: '50%', background: 'var(--dark)', color: '#fff', border: 'none', fontSize: 13, cursor: 'pointer', lineHeight: 1 },
};
