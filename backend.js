/* backend.js — dati su Firebase (Firestore) con accesso tramite account Google.
   Offre all'app le stesse operazioni che faceva lo script Google (Codice.gs), con la stessa logica:
   l'app continua a lavorare sul telefono con la sua coda e qui le modifiche vengono scritte sul database.

   Struttura del database:
     utenti/{uid}                      -> { lista }                  lista di ciascun account
     inviti/{codice}                   -> { lid }                    codice d'invito -> lista
     liste/{lid}                       -> { nome, proprietario, invito, acqVer, creata }
     liste/{lid}/membri/{uid}          -> { nome, email, invito? }
     liste/{lid}/articoli/{id}         -> { nome, qta, reparto, preso, ts, etichette[], urgente }
     liste/{lid}/acquisti/{id}         -> { ms, nome, qta, reparto, arch }   arch = archiviato dopo l'invio del mese
     liste/{lid}/occasioni/{id}        -> { nome, data, icona, arch }
     liste/{lid}/piatti/{id}           -> { occ, portata, nome, voci (JSON) }
     liste/{lid}/meta/catalogo         -> { righe: ["Categoria\tTipologia\tArticolo", …] }
     liste/{lid}/meta/negozi           -> { m: { id: { nome, ordine[] } } }      supermercati con l'ordine dei reparti
     liste/{lid}/meta/carte            -> { m: { id: { nome, num, tipo, col } } }  carte fedeltà
     liste/{lid}/meta/abituali         -> { m: { chiave: { nome, reparto, volte } } }
     codici/{ean}                      -> { a, r, x }               codici a barre imparati (comuni a tutti)          */
(function () {
  "use strict";
  const CFG = window.FIREBASE;
  if (!CFG || !CFG.apiKey || !CFG.projectId) { window.BE = null; return; }
  const VER = "13.5.1", URL = n => `https://www.gstatic.com/firebasejs/${VER}/firebase-${n}.js`;
  let AU, F, auth, db, pronto = null;

  function init() {
    if (!pronto) pronto = (async () => {
      let A;
      try { [A, AU, F] = await Promise.all([import(URL("app")), import(URL("auth")), import(URL("firestore"))]); }
      catch (e) { const x = new Error("non riesco a caricare Firebase (" + e.message + ")"); x.rete = true; throw x; }
      const app = A.initializeApp(CFG);
      auth = AU.getAuth(app);
      db = F.getFirestore(app);
      if (window.FIREBASE_EMULATORE) {
        AU.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
        F.connectFirestoreEmulator(db, "127.0.0.1", 8085);
      }
      await auth.authStateReady();
    })().catch(e => { pronto = null; throw e; });
    return pronto;
  }

  /* ---------- utilità ---------- */
  const chiave = s => String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
  const L = lid => F.doc(db, "liste", lid);
  const C = (lid, c) => F.collection(db, "liste", lid, c);
  const D = (lid, c, id) => F.doc(db, "liste", lid, c, String(id));
  const errCod = (codice, msg) => { const e = new Error(msg); e.codice = codice; return e; };
  /** Traduce gli errori di Firebase nei casi che l'app sa già gestire (rete, lentezza, accesso perso). */
  function traduci(e) {
    if (e.codice || e.rete || e.lento) return e;
    const c = String(e.code || "");
    if (c.includes("permission-denied") || c.includes("unauthenticated")) return errCod("nopin", "Non hai più accesso a questa lista: entra di nuovo.");
    if (c.includes("unavailable") || c.includes("network") || /offline/i.test(e.message)) { const x = new Error("database non raggiungibile (" + (e.message || c) + ")"); x.rete = true; return x; }
    return new Error(e.message || String(e));
  }
  async function conTempo(p, ms) {
    let t;
    try {
      return await Promise.race([p, new Promise((_, ko) => { t = setTimeout(() => { const e = new Error("il database non ha risposto entro " + Math.round(ms / 1000) + " secondi"); e.lento = true; ko(e); }, ms); })]);
    } catch (e) { throw traduci(e); } finally { clearTimeout(t); }
  }
  function serveAccesso() { if (!auth.currentUser) throw errCod("nopin", "Accedi di nuovo con il tuo account Google."); return auth.currentUser; }

  /** Scritture a blocchi: Firestore accetta al massimo 500 scritture per volta. */
  function scrittore() {
    let b = F.writeBatch(db), n = 0;
    const pronti = [];
    const passo = () => { if (++n >= 450) { pronti.push(b); b = F.writeBatch(db); n = 0; } };
    return {
      set(r, v, o) { o ? b.set(r, v, o) : b.set(r, v); passo(); },
      update(r, v) { b.update(r, v); passo(); },
      delete(r) { b.delete(r); passo(); },
      async commit(ms) { if (n) pronti.push(b); for (const x of pronti) await conTempo(x.commit(), ms || 45000); }
    };
  }

  /* ---------- lettura ---------- */
  const artDa = d => { const x = d.data() || {};
    return { id: d.id, nome: String(x.nome || ""), qta: String(x.qta || ""), reparto: String(x.reparto || "Altro"), preso: !!x.preso,
             ts: Number(x.ts) || 0, etichette: Array.isArray(x.etichette) ? x.etichette.map(String) : [], urgente: !!x.urgente }; };
  const catDa = s => (s && s.exists() && Array.isArray(s.data().righe) ? s.data().righe : CATALOGO_BASE.map(r => r.join("\t")))
    .map(r => String(r).split("\t")).filter(r => r[0] && r[2]).map(r => [r[0], r[1] || "Varie", r[2]]);
  const icoDa = s => { const m = (s && s.exists() && s.data().icone) || {}, o = {};
    Object.keys(m).forEach(k => { if (typeof m[k] === "string" && m[k].length <= 8) o[k] = m[k]; }); return o; };
  const mappa = s => { const m = (s && s.exists() && s.data().m) || {}; return Object.keys(m).filter(k => m[k] && m[k].nome).map(k => Object.assign({ id: k }, m[k])); };
  const negDa = s => mappa(s).map(n => ({ id: n.id, nome: String(n.nome), ordine: Array.isArray(n.ordine) ? n.ordine.map(String) : [] }));
  const carDa = s => mappa(s).filter(c => c.num).map(c => ({ id: c.id, nome: String(c.nome), num: String(c.num), tipo: String(c.tipo || "auto"), col: String(c.col || "") }));
  const abiDa = s => { const m = (s && s.exists() && s.data().m) || {};
    return Object.keys(m).filter(k => m[k] && m[k].nome).map(k => ({ k, nome: String(m[k].nome), reparto: String(m[k].reparto || "Altro"), volte: Number(m[k].volte) || 0 })); };
  const occDa = d => { const x = d.data() || {}; return { id: d.id, nome: String(x.nome || ""), data: String(x.data || ""), icona: String(x.icona || "🍽️"), arch: !!x.arch }; };
  const piaDa = d => { const x = d.data() || {}; let voci = []; try { voci = JSON.parse(x.voci || "[]"); } catch (e) { }
    return { id: d.id, occ: String(x.occ || ""), portata: String(x.portata || "Altro"), nome: String(x.nome || ""), voci: Array.isArray(voci) ? voci : [] }; };

  async function stato(lid) {
    await init(); serveAccesso();
    const [lst, art, abi, cat, occ, pia, neg, car] = await conTempo(Promise.all([
      F.getDoc(L(lid)), F.getDocs(C(lid, "articoli")), F.getDoc(D(lid, "meta", "abituali")),
      F.getDoc(D(lid, "meta", "catalogo")), F.getDocs(C(lid, "occasioni")), F.getDocs(C(lid, "piatti")),
      F.getDoc(D(lid, "meta", "negozi")), F.getDoc(D(lid, "meta", "carte"))]), 30000);
    if (!lst.exists()) throw errCod("nopin", "Questa lista non esiste più.");
    return { utente: String(lst.data().nome || ""), articoli: art.docs.map(artDa), abituali: abiDa(abi), catalogo: catDa(cat),
             occasioni: occ.docs.map(occDa), piatti: pia.docs.map(piaDa), codici: null, icone: icoDa(cat), negozi: negDa(neg), carte: carDa(car) };
  }

  /* ---------- operazioni (stesse di Codice.gs, idempotenti) ---------- */
  const nuovoArt = (o, ts) => ({ nome: String(o.nome || "").trim(), qta: String(o.qta || ""), reparto: String(o.reparto || "Altro"), preso: false,
                                 ts: Number(ts) || Date.now(), etichette: (o.etichette || []).map(String), urgente: !!o.urgente });
  const OPS = {
    compra(W, X, lid, id, ts) {
      const a = X.art.get(String(id)); if (!a) return;
      W.set(D(lid, "acquisti", id), { ms: Number(ts) || Date.now(), nome: a.nome, qta: a.qta, reparto: a.reparto, arch: false });
      W.delete(D(lid, "articoli", id)); X.art.delete(String(id)); X.acq = true;
    },
    annullaCompra(W, X, lid, id) { W.delete(D(lid, "acquisti", id)); X.acq = true; },
    eliminaAcquisto(W, X, lid, id) { OPS.annullaCompra(W, X, lid, id); },
    /** Dopo l'invio del mese: gli acquisti escono dall'app ma restano nel database (archiviati). */
    eliminaAcquisti(W, X, lid, ids) {
      (ids || []).forEach(id => W.set(D(lid, "acquisti", id), { arch: true, archiviato: F.serverTimestamp() }, { merge: true }));
      X.acq = true;
    },
    ripristinaAcquisto(W, X, lid, x) {
      W.set(D(lid, "acquisti", x[0]), { ms: Number(x[1]) || Date.now(), nome: String(x[2] || ""), qta: String(x[3] || ""), reparto: String(x[4] || "Altro"), arch: false });
      X.acq = true;
    },
    aggiungi(W, X, lid, o) {
      const k = chiave(o.nome); if (!k) return;
      const gruppo = String((o.etichette || [])[0] || "");
      for (const a of X.art.values()) if (a.id === String(o.id) || (!a.preso && chiave(a.nome) === k && String((a.etichette || [])[0] || "") === gruppo)) return;
      const n = nuovoArt(o);
      W.set(D(lid, "articoli", o.id), n); X.art.set(String(o.id), Object.assign({ id: String(o.id) }, n));
      if (gruppo) return;                                     // gli ingredienti dei menu non contano negli «abituali»
      W.set(D(lid, "meta", "abituali"), { m: { [k]: { nome: n.nome, reparto: n.reparto, volte: F.increment(1) } } }, { merge: true });
    },
    aggiorna(W, X, lid, id, c) {
      const a = X.art.get(String(id)); if (!a || !c) return;
      const u = {};
      ["nome", "qta", "reparto"].forEach(f => { if (f in c) u[f] = String(c[f] ?? ""); });
      ["preso", "urgente"].forEach(f => { if (f in c) u[f] = !!c[f]; });
      if (c.etichette) u.etichette = c.etichette.map(String);
      if (Object.keys(u).length) { W.update(D(lid, "articoli", id), u); Object.assign(a, u); }
    },
    elimina(W, X, lid, id) { if (X.art.has(String(id))) { W.delete(D(lid, "articoli", id)); X.art.delete(String(id)); } },
    ripristina(W, X, lid, lista) {
      (lista || []).forEach(o => { if (X.art.has(String(o.id))) return;
        const n = nuovoArt(o, o.ts); W.set(D(lid, "articoli", o.id), n); X.art.set(String(o.id), Object.assign({ id: String(o.id) }, n)); });
    },
    salvaOccasione(W, X, lid, o) {
      W.set(D(lid, "occasioni", o.id), { nome: String(o.nome || "Occasione").slice(0, 60), data: String(o.data || ""), icona: String(o.icona || "🍽️"), arch: !!o.arch });
    },
    eliminaOccasione(W, X, lid, id) {
      X.pia.forEach(p => { if (p.occ === String(id)) W.delete(D(lid, "piatti", p.id)); });
      W.delete(D(lid, "occasioni", id));
    },
    salvaPiatto(W, X, lid, p) {
      W.set(D(lid, "piatti", p.id), { occ: String(p.occ), portata: String(p.portata || "Altro"), nome: String(p.nome || "").slice(0, 60), voci: JSON.stringify(p.voci || []) });
    },
    eliminaPiatto(W, X, lid, id) { W.delete(D(lid, "piatti", id)); },
    eliminaAbituale(W, X, lid, k) { W.set(D(lid, "meta", "abituali"), { m: { [String(k)]: F.deleteField() } }, { merge: true }); },
    /** Nuovo articolo nel catalogo: subito dopo la sua tipologia, o in coda alla categoria. */
    aggiungiCatalogo(W, X, lid, voce) {
      const c = String(voce[0] || "").trim(), t = String(voce[1] || "").trim(), a = String(voce[2] || "").trim().slice(0, 60);
      if (!c || !t || !a) throw new Error("voce incompleta");
      let dopo = -1, dopoCat = -1;
      for (let i = 0; i < X.cat.length; i++) { const r = X.cat[i];
        if (r[0] === c && r[1] === t && chiave(r[2]) === chiave(a)) return;
        if (r[0] === c) dopoCat = i; if (r[0] === c && r[1] === t) dopo = i; }
      const i = dopo >= 0 ? dopo : dopoCat;
      if (i >= 0) X.cat.splice(i + 1, 0, [c, t, a]); else X.cat.push([c, t, a]);
      X.catMod = true;
    },
    /* ----- supermercati e carte fedeltà ----- */
    salvaNegozio(W, X, lid, n) {
      const v = { nome: String(n.nome || "").trim().slice(0, 40), ordine: (n.ordine || []).map(String).slice(0, 200) }; if (!n.id || !v.nome) throw new Error("supermercato incompleto");
      W.set(D(lid, "meta", "negozi"), { m: { [n.id]: v } }, { merge: true });
      X.neg = X.neg.filter(x => x.id !== n.id).concat(Object.assign({ id: n.id }, v));
    },
    eliminaNegozio(W, X, lid, id) { W.set(D(lid, "meta", "negozi"), { m: { [String(id)]: F.deleteField() } }, { merge: true }); X.neg = X.neg.filter(x => x.id !== id); },
    salvaCarta(W, X, lid, c) {
      const v = { nome: String(c.nome || "").trim().slice(0, 40), num: String(c.num || "").slice(0, 200), tipo: String(c.tipo || "auto").slice(0, 10), col: String(c.col || "").slice(0, 10) };
      if (!c.id || !v.nome || !v.num) throw new Error("carta incompleta");
      W.set(D(lid, "meta", "carte"), { m: { [c.id]: v } }, { merge: true });
    },
    eliminaCarta(W, X, lid, id) { W.set(D(lid, "meta", "carte"), { m: { [String(id)]: F.deleteField() } }, { merge: true }); },
    /* ----- voci e sottovoci del catalogo ----- */
    nuovaVoce(W, X, lid, nome, icona, sotto, arts) {
      nome = String(nome || "").trim().slice(0, 40); sotto = String(sotto || "").trim().slice(0, 40);
      if (!nome || !sotto || !Array.isArray(arts) || !arts.length) throw new Error("voce incompleta");
      if (X.cat.some(r => chiave(r[0]) === chiave(nome))) return;                 // già creata (operazione ripetuta)
      let i = X.cat.findIndex(r => r[0] === "Farmacia"); if (i < 0) i = X.cat.length;
      X.cat.splice(i, 0, ...arts.map(a => [nome, sotto, String(a).trim().slice(0, 60)]).filter(r => r[2]));
      if (icona) X.ico[nome] = String(icona).slice(0, 8);
      X.catMod = true;
    },
    /** Rinomina una voce (e/o ne cambia l'icona): segue anche gli articoli in lista e gli abituali. */
    modificaVoce(W, X, lid, vecchio, nuovo, icona) {
      nuovo = String(nuovo || "").trim().slice(0, 40); if (!vecchio || !nuovo) return;
      if (nuovo !== vecchio) {
        X.cat.forEach(r => { if (r[0] === vecchio) r[0] = nuovo; });
        for (const a of X.art.values()) if (a.reparto === vecchio) { W.update(D(lid, "articoli", a.id), { reparto: nuovo }); a.reparto = nuovo; }
        X.abi.forEach(h => { if (h.reparto === vecchio) W.set(D(lid, "meta", "abituali"), { m: { [h.k]: { reparto: nuovo } } }, { merge: true }); });
        X.neg.forEach(n => { if (!n.ordine.includes(vecchio)) return; n.ordine = n.ordine.map(r => r === vecchio ? nuovo : r);
          W.set(D(lid, "meta", "negozi"), { m: { [n.id]: { ordine: n.ordine } } }, { merge: true }); });
        delete X.ico[vecchio];
      }
      if (icona) X.ico[nuovo] = String(icona).slice(0, 8);
      X.catMod = true;
    },
    eliminaVoce(W, X, lid, nome) { X.cat = X.cat.filter(r => r[0] !== nome); delete X.ico[nome]; X.catMod = true; },
    modificaSotto(W, X, lid, voce, vecchio, nuovo) {
      nuovo = String(nuovo || "").trim().slice(0, 40); if (!nuovo) return;
      X.cat.forEach(r => { if (r[0] === voce && r[1] === vecchio) r[1] = nuovo; }); X.catMod = true;
    },
    eliminaSotto(W, X, lid, voce, sotto) { X.cat = X.cat.filter(r => !(r[0] === voce && r[1] === sotto)); X.catMod = true; },
    eliminaCatalogo(W, X, lid, voce) {
      const i = X.cat.findIndex(r => r[0] === voce[0] && r[1] === voce[1] && chiave(r[2]) === chiave(voce[2]));
      if (i >= 0) { X.cat.splice(i, 1); X.catMod = true; }
    },
    /** Codice a barre -> articolo (comune a tutti gli utenti dell'app). */
    salvaCodice(W, X, lid, v) {
      const cod = String(v[0] || "").replace(/\D/g, ""), art = String(v[1] || "").trim();
      if (!cod || !art) throw new Error("codice o articolo mancante");
      W.set(F.doc(db, "codici", cod), { a: art, r: String(v[2] || "Altro"), x: String(v[3] || ""), t: F.serverTimestamp() });
    }
  };

  async function eseguiOps(lid, ops) {
    await init(); serveAccesso();
    /* operazione che questa versione non conosce: non mando nulla, così resta nella coda del telefono e non si perde */
    const ignota = ops.find(o => !OPS[o.fn]);
    if (ignota) throw new Error("questa versione dell'app è vecchia: chiudila e riaprila (operazione «" + ignota.fn + "»)");
    const usa = nomi => ops.some(o => nomi.includes(o.fn));
    const CATOPS = ["aggiungiCatalogo", "eliminaCatalogo", "nuovaVoce", "modificaVoce", "eliminaVoce", "modificaSotto", "eliminaSotto"];
    const [a, p, c, h, g] = await conTempo(Promise.all([
      usa(["compra", "aggiungi", "aggiorna", "elimina", "ripristina", "modificaVoce"]) ? F.getDocs(C(lid, "articoli")) : null,
      usa(["eliminaOccasione"]) ? F.getDocs(C(lid, "piatti")) : null,
      usa(CATOPS) ? F.getDoc(D(lid, "meta", "catalogo")) : null,
      usa(["modificaVoce"]) ? F.getDoc(D(lid, "meta", "abituali")) : null,
      usa(["modificaVoce"]) ? F.getDoc(D(lid, "meta", "negozi")) : null]), 30000);
    const X = { art: new Map(a ? a.docs.map(d => [d.id, artDa(d)]) : []), pia: p ? p.docs.map(piaDa) : [], cat: c ? catDa(c) : [],
                ico: c ? icoDa(c) : {}, abi: h ? abiDa(h) : [], neg: g ? negDa(g) : [], acq: false, catMod: false };
    const W = scrittore(), errori = [];
    for (const o of ops) {
      try { if (!OPS[o.fn]) throw new Error("operazione sconosciuta"); OPS[o.fn].apply(null, [W, X, lid].concat(o.args || [])); }
      catch (x) { errori.push(o.fn + ": " + x.message); }            // un'operazione errata non blocca le altre
    }
    if (X.catMod) W.set(D(lid, "meta", "catalogo"), { righe: X.cat.map(r => r.join("\t")), icone: X.ico });
    if (X.acq) W.update(L(lid), { acqVer: F.increment(1) });
    await W.commit();
    const s = await stato(lid);
    s.errori = errori;
    return s;
  }

  /** Storico: con la versione già nota ("ver") non rilegge gli acquisti. */
  async function storico(lid, ver) {
    await init(); serveAccesso();
    const l = await conTempo(F.getDoc(L(lid)), 30000);
    if (!l.exists()) throw errCod("nopin", "Questa lista non esiste più.");
    const v = String(l.data().acqVer || 0);
    if (ver && String(ver) === v) return { invariato: true, ver: v };
    const q = await conTempo(F.getDocs(F.query(C(lid, "acquisti"), F.where("arch", "==", false))), 30000);
    return { ver: v, acquisti: q.docs.map(d => { const x = d.data(); return [d.id, Number(x.ms) || 0, String(x.nome || ""), String(x.qta || ""), String(x.reparto || "Altro")]; }) };
  }

  /** Codice a barre già imparato (da qualsiasi utente)? -> [codice, articolo, reparto] */
  async function codice(ean) {
    await init(); serveAccesso();
    const s = await conTempo(F.getDoc(F.doc(db, "codici", String(ean))), 15000);
    return s.exists() ? [s.id, String(s.data().a || ""), String(s.data().r || "Altro")] : null;
  }

  /* ---------- account, liste, inviti ---------- */
  const conto = () => { const u = auth && auth.currentUser; return u ? { uid: u.uid, nome: u.displayName || "", email: u.email || "" } : null; };

  async function accedi() {
    await init();
    const p = new AU.GoogleAuthProvider();
    p.setCustomParameters({ prompt: "select_account" });
    if (window.FIREBASE_TEST_UTENTE) {                         // solo per le prove con l'emulatore
      await AU.signInWithCredential(auth, AU.GoogleAuthProvider.credential(JSON.stringify(window.FIREBASE_TEST_UTENTE)));
      return conto();
    }
    try { await AU.signInWithPopup(auth, p); }
    catch (e) {
      const c = String(e.code || "");
      if (c.includes("popup-blocked") || c.includes("operation-not-supported")) { await AU.signInWithRedirect(auth, p); return null; }
      if (c.includes("popup-closed") || c.includes("cancelled-popup")) return null;
      if (c.includes("unauthorized-domain")) throw new Error("questo indirizzo non è tra i «Domini autorizzati» di Firebase Authentication");
      if (c.includes("operation-not-allowed")) throw new Error("l'accesso con Google non è attivo in Firebase Authentication → Metodo di accesso");
      throw traduci(e);
    }
    return conto();
  }
  async function esci() { try { await init(); await AU.signOut(auth); } catch (e) { } }

  /** Lista collegata a questo account (o null). */
  async function miaLista() {
    await init(); const u = serveAccesso();
    const s = await conTempo(F.getDoc(F.doc(db, "utenti", u.uid)), 20000);
    const lid = s.exists() ? String(s.data().lista || "") : "";
    if (!lid) return null;
    try { const l = await conTempo(F.getDoc(L(lid)), 20000); return l.exists() ? { lid, nome: String(l.data().nome || "") } : null; }
    catch (e) { if (e.codice === "nopin") return null; throw e; }     // tolto dalla lista
  }

  const ALF = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const nuovoCodice = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => ALF[b % ALF.length]).join("");

  async function creaLista(nome) {
    await init(); const u = serveAccesso();
    nome = String(nome || "").trim().slice(0, 40) || (u.displayName || "La mia lista");
    const ref = F.doc(C0()), lid = ref.id, cod = nuovoCodice();
    const b1 = F.writeBatch(db);
    b1.set(ref, { nome, proprietario: u.uid, creata: F.serverTimestamp(), acqVer: 0, invito: "" });
    b1.set(F.doc(db, "liste", lid, "membri", u.uid), { nome: u.displayName || "", email: u.email || "", entrato: F.serverTimestamp() });
    await conTempo(b1.commit(), 30000);
    const b2 = F.writeBatch(db);
    b2.set(F.doc(db, "inviti", cod), { lid });
    b2.update(ref, { invito: cod });
    b2.set(D(lid, "meta", "catalogo"), { righe: CATALOGO_BASE.map(r => r.join("\t")) });
    b2.set(F.doc(db, "utenti", u.uid), { lista: lid });
    await conTempo(b2.commit(), 30000);
    return { lid, nome };
  }
  const C0 = () => F.collection(db, "liste");

  async function entraInvito(codice) {
    await init(); const u = serveAccesso();
    codice = String(codice || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (codice.length < 8) throw errCod("invito", "Il codice d'invito ha 8 caratteri.");
    const s = await conTempo(F.getDoc(F.doc(db, "inviti", codice)), 20000);
    if (!s.exists()) throw errCod("invito", "Codice d'invito non valido (forse è stato cambiato).");
    const lid = String(s.data().lid);
    const b = F.writeBatch(db);
    b.set(F.doc(db, "liste", lid, "membri", u.uid), { nome: u.displayName || "", email: u.email || "", invito: codice, entrato: F.serverTimestamp() });
    b.set(F.doc(db, "utenti", u.uid), { lista: lid });
    await conTempo(b.commit(), 30000);
    const l = await conTempo(F.getDoc(L(lid)), 20000);
    return { lid, nome: String(l.data().nome || "") };
  }

  /** Preferenze dell'account (aspetto e tema): seguono l'utente su tutti i telefoni e dopo ogni nuovo accesso. */
  async function leggiPref() {
    await init(); const u = serveAccesso();
    const s = await conTempo(F.getDoc(F.doc(db, "utenti", u.uid)), 15000);
    const p = (s.exists() && s.data().pref) || null;
    return p && typeof p === "object" ? { aspetto: String(p.aspetto || ""), tema: String(p.tema || "") } : null;
  }
  async function salvaPref(p) {
    await init(); const u = serveAccesso();
    await conTempo(F.setDoc(F.doc(db, "utenti", u.uid), { pref: { aspetto: String(p.aspetto || "classico"), tema: String(p.tema || "auto") } }, { merge: true }), 20000);
  }

  /** Dati per il pannello «Condividi»: codice d'invito e membri. */
  async function condivisione(lid) {
    await init(); const u = serveAccesso();
    const [l, m] = await conTempo(Promise.all([F.getDoc(L(lid)), F.getDocs(F.collection(db, "liste", lid, "membri"))]), 20000);
    const d = l.data() || {};
    return { nome: String(d.nome || ""), invito: String(d.invito || ""), proprietario: d.proprietario === u.uid,
             membri: m.docs.map(x => ({ uid: x.id, nome: String(x.data().nome || ""), email: String(x.data().email || ""), io: x.id === u.uid, capo: x.id === d.proprietario })) };
  }
  /** Nuovo codice d'invito: il vecchio smette di funzionare (chi è già dentro resta). */
  async function cambiaInvito(lid) {
    await init(); serveAccesso();
    const l = await conTempo(F.getDoc(L(lid)), 20000), vecchio = String((l.data() || {}).invito || ""), cod = nuovoCodice();
    const b = F.writeBatch(db);
    b.set(F.doc(db, "inviti", cod), { lid });
    b.update(L(lid), { invito: cod });
    if (vecchio) b.delete(F.doc(db, "inviti", vecchio));
    await conTempo(b.commit(), 30000);
    return cod;
  }
  /** Il proprietario toglie qualcuno dalla lista (o ci si toglie da soli). */
  async function togliMembro(lid, uid) {
    await init(); const u = serveAccesso();
    const b = F.writeBatch(db);
    b.delete(F.doc(db, "liste", lid, "membri", uid));
    if (uid === u.uid) b.delete(F.doc(db, "utenti", uid));
    await conTempo(b.commit(), 30000);
  }
  async function rinomina(lid, nome) {
    await init(); serveAccesso();
    nome = String(nome || "").trim().slice(0, 40); if (!nome) return;
    await conTempo(F.updateDoc(L(lid), { nome }), 20000);
  }

  /** Aggiornamenti in tempo reale degli articoli (altri telefoni della stessa lista). */
  function ascolta(lid, cb) {
    if (!db || !auth || !auth.currentUser) return () => { };
    return F.onSnapshot(C(lid, "articoli"), s => { if (!s.metadata.hasPendingWrites && !s.metadata.fromCache) cb(s.docs.map(artDa)); }, () => { });
  }

  /** Copia una tantum dei dati della vecchia app (foglio Google) nella lista. */
  async function importa(lid, st, acquisti) {
    await init(); serveAccesso();
    const W = scrittore();
    (st.articoli || []).filter(a => !a.preso).forEach(a => W.set(D(lid, "articoli", a.id), nuovoArt(a, a.ts)));
    const m = {};
    (st.abituali || []).forEach(h => { if (h.k && h.nome) m[h.k] = { nome: h.nome, reparto: h.reparto || "Altro", volte: Number(h.volte) || 1 }; });
    if (Object.keys(m).length) W.set(D(lid, "meta", "abituali"), { m }, { merge: true });
    if ((st.catalogo || []).length) W.set(D(lid, "meta", "catalogo"), { righe: st.catalogo.map(r => [r[0], r[1], r[2]].join("\t")) });
    const occ = st.occasioni || [], pia = st.piatti || [];
    occ.forEach(o => OPS.salvaOccasione(W, null, lid, o));
    pia.forEach(p => OPS.salvaPiatto(W, null, lid, p));
    (acquisti || []).forEach(x => OPS.ripristinaAcquisto(W, {}, lid, x));
    (st.codici || []).forEach(c => { if (c[0] && c[1]) W.set(F.doc(db, "codici", String(c[0])), { a: String(c[1]), r: String(c[2] || "Altro"), x: "", t: F.serverTimestamp() }); });
    W.update(L(lid), { acqVer: F.increment(1) });
    await W.commit(60000);
    return { articoli: (st.articoli || []).filter(a => !a.preso).length, acquisti: (acquisti || []).length, menu: occ.length };
  }

  window.BE = { versione: 331, init, conto, accedi, esci, miaLista, creaLista, entraInvito, condivisione, cambiaInvito, togliMembro, rinomina,
                stato, eseguiOps, storico, codice, ascolta, importa, leggiPref, salvaPref };

  /* ---------- catalogo iniziale di una lista nuova (stesso del foglio Google, versione 2) ---------- */
  const CATALOGO_BASE = [["Frutta","Agrumi","Arance"],["Frutta","Agrumi","Arance da spremuta"],["Frutta","Agrumi","Mandarini"],["Frutta","Agrumi","Clementine"],["Frutta","Agrumi","Limoni"],["Frutta","Agrumi","Pompelmi"],["Frutta","Agrumi","Lime"],["Frutta","Agrumi","Cedro"],["Frutta","Mele e pere","Mele Golden"],["Frutta","Mele e pere","Mele Fuji"],["Frutta","Mele e pere","Mele Granny Smith"],["Frutta","Mele e pere","Mele Stark rosse"],["Frutta","Mele e pere","Pere Abate"],["Frutta","Mele e pere","Pere Williams"],["Frutta","Mele e pere","Mele Renette"],["Frutta","Mele e pere","Pere Kaiser"],["Frutta","Frutta varia","Banane"],["Frutta","Frutta varia","Kiwi"],["Frutta","Frutta varia","Ananas"],["Frutta","Frutta varia","Uva bianca"],["Frutta","Frutta varia","Uva nera"],["Frutta","Frutta varia","Fragole"],["Frutta","Frutta varia","Pesche"],["Frutta","Frutta varia","Albicocche"],["Frutta","Frutta varia","Ciliegie"],["Frutta","Frutta varia","Melone"],["Frutta","Frutta varia","Anguria"],["Frutta","Frutta varia","Avocado"],["Frutta","Frutta varia","Mango"],["Frutta","Frutta varia","Kaki"],["Frutta","Frutta varia","Fichi"],["Frutta","Frutta varia","Melograno"],["Frutta","Frutta varia","Prugne"],["Frutta","Frutta varia","Mirtilli"],["Frutta","Frutta varia","Lamponi"],["Frutta","Frutta varia","Castagne"],["Frutta","Frutta secca","Noci"],["Frutta","Frutta secca","Mandorle"],["Frutta","Frutta secca","Nocciole"],["Frutta","Frutta secca","Pistacchi"],["Frutta","Frutta secca","Arachidi"],["Frutta","Frutta secca","Datteri"],["Frutta","Frutta secca","Prugne secche"],["Frutta","Frutta secca","Anacardi"],["Frutta","Frutta secca","Uvetta"],["Frutta","Frutta secca","Albicocche secche"],["Frutta","Frutta secca","Fichi secchi"],["Frutta","Frutta secca","Pinoli"],["Verdura","Insalate","Lattuga"],["Verdura","Insalate","Iceberg"],["Verdura","Insalate","Rucola"],["Verdura","Insalate","Valeriana"],["Verdura","Insalate","Radicchio"],["Verdura","Insalate","Insalata in busta"],["Verdura","Insalate","Spinacini"],["Verdura","Insalate","Indivia"],["Verdura","Insalate","Scarola"],["Verdura","Insalate","Puntarelle"],["Verdura","Ortaggi","Pomodori ramati"],["Verdura","Ortaggi","Pomodorini ciliegino"],["Verdura","Ortaggi","Pomodori San Marzano"],["Verdura","Ortaggi","Zucchine"],["Verdura","Ortaggi","Melanzane"],["Verdura","Ortaggi","Peperoni"],["Verdura","Ortaggi","Cetrioli"],["Verdura","Ortaggi","Carote"],["Verdura","Ortaggi","Sedano"],["Verdura","Ortaggi","Finocchi"],["Verdura","Ortaggi","Pomodori datterini"],["Verdura","Ortaggi","Fagiolini"],["Verdura","Ortaggi","Zucca"],["Verdura","Ortaggi","Ravanelli"],["Verdura","Ortaggi","Barbabietole"],["Verdura","Ortaggi","Asparagi"],["Verdura","Cavoli e verdure a foglia","Broccoli"],["Verdura","Cavoli e verdure a foglia","Cavolfiore"],["Verdura","Cavoli e verdure a foglia","Cavolo cappuccio"],["Verdura","Cavoli e verdure a foglia","Verza"],["Verdura","Cavoli e verdure a foglia","Spinaci"],["Verdura","Cavoli e verdure a foglia","Bietole"],["Verdura","Cavoli e verdure a foglia","Cime di rapa"],["Verdura","Cavoli e verdure a foglia","Carciofi"],["Verdura","Cavoli e verdure a foglia","Cicoria"],["Verdura","Cavoli e verdure a foglia","Cavolo nero"],["Verdura","Cavoli e verdure a foglia","Cavolini di Bruxelles"],["Verdura","Cavoli e verdure a foglia","Broccoletti"],["Verdura","Patate, cipolle, aglio","Patate"],["Verdura","Patate, cipolle, aglio","Patate novelle"],["Verdura","Patate, cipolle, aglio","Cipolle bianche"],["Verdura","Patate, cipolle, aglio","Cipolle rosse"],["Verdura","Patate, cipolle, aglio","Aglio"],["Verdura","Patate, cipolle, aglio","Scalogno"],["Verdura","Patate, cipolle, aglio","Porri"],["Verdura","Patate, cipolle, aglio","Patate dolci"],["Verdura","Patate, cipolle, aglio","Cipolle dorate"],["Verdura","Patate, cipolle, aglio","Cipollotti"],["Verdura","Erbe e funghi","Basilico"],["Verdura","Erbe e funghi","Prezzemolo"],["Verdura","Erbe e funghi","Rosmarino"],["Verdura","Erbe e funghi","Salvia"],["Verdura","Erbe e funghi","Menta"],["Verdura","Erbe e funghi","Champignon"],["Verdura","Erbe e funghi","Funghi porcini"],["Verdura","Erbe e funghi","Timo"],["Verdura","Erbe e funghi","Alloro"],["Verdura","Erbe e funghi","Erba cipollina"],["Verdura","Erbe e funghi","Funghi misti"],["Verdura","Erbe e funghi","Zenzero fresco"],["Carne","Manzo","Bistecca"],["Carne","Manzo","Fettine di manzo"],["Carne","Manzo","Macinato di manzo"],["Carne","Manzo","Spezzatino"],["Carne","Manzo","Arrosto di manzo"],["Carne","Manzo","Filetto di manzo"],["Carne","Manzo","Carne per brodo"],["Carne","Manzo","Roast beef"],["Carne","Manzo","Carpaccio"],["Carne","Manzo","Straccetti di manzo"],["Carne","Vitello","Fettine di vitello"],["Carne","Vitello","Scaloppine"],["Carne","Vitello","Ossobuco"],["Carne","Vitello","Arrosto di vitello"],["Carne","Vitello","Macinato di vitello"],["Carne","Vitello","Noce di vitello"],["Carne","Vitello","Girello"],["Carne","Maiale","Braciole di maiale"],["Carne","Maiale","Lonza"],["Carne","Maiale","Costine"],["Carne","Maiale","Salsicce"],["Carne","Maiale","Filetto di maiale"],["Carne","Maiale","Macinato misto"],["Carne","Maiale","Arista"],["Carne","Maiale","Stinco di maiale"],["Carne","Maiale","Cotechino"],["Carne","Maiale","Zampone"],["Carne","Pollo e tacchino","Petto di pollo"],["Carne","Pollo e tacchino","Fettine di pollo"],["Carne","Pollo e tacchino","Cosce di pollo"],["Carne","Pollo e tacchino","Sovracosce"],["Carne","Pollo e tacchino","Ali di pollo"],["Carne","Pollo e tacchino","Pollo intero"],["Carne","Pollo e tacchino","Fesa di tacchino"],["Carne","Pollo e tacchino","Fettine di tacchino"],["Carne","Pollo e tacchino","Cotolette di pollo"],["Carne","Pollo e tacchino","Faraona"],["Carne","Pollo e tacchino","Anatra"],["Carne","Pollo e tacchino","Fegatini"],["Carne","Agnello e coniglio","Abbacchio"],["Carne","Agnello e coniglio","Costolette d'agnello"],["Carne","Agnello e coniglio","Coniglio"],["Carne","Agnello e coniglio","Cosciotto d'agnello"],["Carne","Agnello e coniglio","Capretto"],["Carne","Preparati","Hamburger"],["Carne","Preparati","Polpette"],["Carne","Preparati","Spiedini"],["Carne","Preparati","Cotolette impanate"],["Carne","Preparati","Wurstel"],["Carne","Preparati","Involtini"],["Carne","Preparati","Saltimbocca"],["Carne","Preparati","Polpettone"],["Pesce","Pesce fresco","Orata"],["Pesce","Pesce fresco","Spigola"],["Pesce","Pesce fresco","Salmone fresco"],["Pesce","Pesce fresco","Pesce spada"],["Pesce","Pesce fresco","Merluzzo"],["Pesce","Pesce fresco","Nasello"],["Pesce","Pesce fresco","Sogliola"],["Pesce","Pesce fresco","Alici"],["Pesce","Pesce fresco","Trota"],["Pesce","Pesce fresco","Rombo"],["Pesce","Pesce fresco","Triglie"],["Pesce","Pesce fresco","Sarde"],["Pesce","Pesce fresco","Tonno fresco"],["Pesce","Molluschi e crostacei","Cozze"],["Pesce","Molluschi e crostacei","Vongole"],["Pesce","Molluschi e crostacei","Calamari"],["Pesce","Molluschi e crostacei","Seppie"],["Pesce","Molluschi e crostacei","Polpo"],["Pesce","Molluschi e crostacei","Gamberi"],["Pesce","Molluschi e crostacei","Scampi"],["Pesce","Molluschi e crostacei","Gamberoni"],["Pesce","Molluschi e crostacei","Mazzancolle"],["Pesce","Molluschi e crostacei","Totani"],["Pesce","Molluschi e crostacei","Moscardini"],["Pesce","Pesce surgelato","Filetti di merluzzo"],["Pesce","Pesce surgelato","Nasello surgelato"],["Pesce","Pesce surgelato","Bastoncini di pesce"],["Pesce","Pesce surgelato","Gamberi surgelati"],["Pesce","Pesce surgelato","Misto mare"],["Pesce","Pesce surgelato","Calamari surgelati"],["Pesce","Pesce surgelato","Cotolette di pesce"],["Pesce","Pesce surgelato","Polpo surgelato"],["Pesce","Pesce surgelato","Filetti di platessa"],["Pesce","Pesce conservato","Tonno in scatola"],["Pesce","Pesce conservato","Sgombro"],["Pesce","Pesce conservato","Salmone affumicato"],["Pesce","Pesce conservato","Acciughe"],["Pesce","Pesce conservato","Baccalà"],["Pesce","Pesce conservato","Tonno in vetro"],["Pesce","Pesce conservato","Sardine in scatola"],["Pesce","Pesce conservato","Pesce spada affumicato"],["Salumi e formaggi","Salumi","Prosciutto crudo"],["Salumi e formaggi","Salumi","Prosciutto cotto"],["Salumi e formaggi","Salumi","Mortadella"],["Salumi e formaggi","Salumi","Salame"],["Salumi e formaggi","Salumi","Bresaola"],["Salumi e formaggi","Salumi","Speck"],["Salumi e formaggi","Salumi","Coppa"],["Salumi e formaggi","Salumi","Pancetta"],["Salumi e formaggi","Salumi","Guanciale"],["Salumi e formaggi","Salumi","Porchetta"],["Salumi e formaggi","Salumi","Fesa di tacchino a fette"],["Salumi e formaggi","Salumi","Lardo"],["Salumi e formaggi","Salumi","Salsiccia stagionata"],["Salumi e formaggi","Formaggi freschi","Mozzarella"],["Salumi e formaggi","Formaggi freschi","Mozzarella di bufala"],["Salumi e formaggi","Formaggi freschi","Burrata"],["Salumi e formaggi","Formaggi freschi","Ricotta"],["Salumi e formaggi","Formaggi freschi","Stracchino"],["Salumi e formaggi","Formaggi freschi","Crescenza"],["Salumi e formaggi","Formaggi freschi","Formaggio spalmabile"],["Salumi e formaggi","Formaggi freschi","Fiordilatte"],["Salumi e formaggi","Formaggi freschi","Mascarpone"],["Salumi e formaggi","Formaggi freschi","Primo sale"],["Salumi e formaggi","Formaggi freschi","Robiola"],["Salumi e formaggi","Formaggi freschi","Feta"],["Salumi e formaggi","Formaggi stagionati","Parmigiano Reggiano"],["Salumi e formaggi","Formaggi stagionati","Grana Padano"],["Salumi e formaggi","Formaggi stagionati","Pecorino romano"],["Salumi e formaggi","Formaggi stagionati","Provolone"],["Salumi e formaggi","Formaggi stagionati","Fontina"],["Salumi e formaggi","Formaggi stagionati","Gorgonzola"],["Salumi e formaggi","Formaggi stagionati","Emmental"],["Salumi e formaggi","Formaggi stagionati","Scamorza"],["Salumi e formaggi","Formaggi stagionati","Asiago"],["Salumi e formaggi","Formaggi stagionati","Taleggio"],["Salumi e formaggi","Formaggi stagionati","Caciocavallo"],["Salumi e formaggi","Formaggi stagionati","Sottilette"],["Salumi e formaggi","Formaggi stagionati","Formaggio a fette"],["Salumi e formaggi","Grattugiati","Parmigiano grattugiato"],["Salumi e formaggi","Grattugiati","Pecorino grattugiato"],["Salumi e formaggi","Grattugiati","Grana grattugiato"],["Latte, uova e frigo","Latte","Latte intero"],["Latte, uova e frigo","Latte","Latte parzialmente scremato"],["Latte, uova e frigo","Latte","Latte senza lattosio"],["Latte, uova e frigo","Latte","Latte vegetale"],["Latte, uova e frigo","Latte","Latte scremato"],["Latte, uova e frigo","Latte","Latte a lunga conservazione"],["Latte, uova e frigo","Yogurt","Yogurt bianco"],["Latte, uova e frigo","Yogurt","Yogurt alla frutta"],["Latte, uova e frigo","Yogurt","Yogurt greco"],["Latte, uova e frigo","Yogurt","Yogurt da bere"],["Latte, uova e frigo","Yogurt","Kefir"],["Latte, uova e frigo","Yogurt","Budino"],["Latte, uova e frigo","Uova, burro e panna","Uova"],["Latte, uova e frigo","Uova, burro e panna","Burro"],["Latte, uova e frigo","Uova, burro e panna","Panna da cucina"],["Latte, uova e frigo","Uova, burro e panna","Panna da montare"],["Latte, uova e frigo","Uova, burro e panna","Margarina"],["Latte, uova e frigo","Uova, burro e panna","Albumi"],["Latte, uova e frigo","Pronti da frigo","Pasta fresca"],["Latte, uova e frigo","Pronti da frigo","Gnocchi"],["Latte, uova e frigo","Pronti da frigo","Pasta sfoglia"],["Latte, uova e frigo","Pronti da frigo","Pasta brisée"],["Latte, uova e frigo","Pronti da frigo","Pizza da stendere"],["Latte, uova e frigo","Pronti da frigo","Tortellini"],["Latte, uova e frigo","Pronti da frigo","Ravioli"],["Latte, uova e frigo","Pronti da frigo","Piadine"],["Latte, uova e frigo","Pronti da frigo","Hummus"],["Pane e colazione","Pane","Pane comune"],["Pane e colazione","Pane","Pane integrale"],["Pane e colazione","Pane","Pane in cassetta"],["Pane e colazione","Pane","Panini"],["Pane e colazione","Pane","Rosette"],["Pane e colazione","Pane","Focaccia"],["Pane e colazione","Pane","Pizza bianca"],["Pane e colazione","Pane","Pane casereccio"],["Pane e colazione","Pane","Baguette"],["Pane e colazione","Pane","Panini per hamburger"],["Pane e colazione","Pane","Pane per tramezzini"],["Pane e colazione","Sostituti del pane","Grissini"],["Pane e colazione","Sostituti del pane","Crackers"],["Pane e colazione","Sostituti del pane","Fette biscottate"],["Pane e colazione","Sostituti del pane","Taralli"],["Pane e colazione","Sostituti del pane","Gallette di riso"],["Pane e colazione","Sostituti del pane","Friselle"],["Pane e colazione","Sostituti del pane","Pane carasau"],["Pane e colazione","Sostituti del pane","Gallette di mais"],["Pane e colazione","Colazione","Biscotti"],["Pane e colazione","Colazione","Cornetti"],["Pane e colazione","Colazione","Merendine"],["Pane e colazione","Colazione","Cereali"],["Pane e colazione","Colazione","Muesli"],["Pane e colazione","Colazione","Marmellata"],["Pane e colazione","Colazione","Crema di nocciole"],["Pane e colazione","Colazione","Miele"],["Pane e colazione","Colazione","Plumcake"],["Pane e colazione","Colazione","Crostatine"],["Pane e colazione","Colazione","Fiocchi d'avena"],["Pane e colazione","Colazione","Pane tostato"],["Pane e colazione","Colazione","Confettura"],["Pasta, riso e dispensa","Pasta","Spaghetti"],["Pasta, riso e dispensa","Pasta","Penne"],["Pasta, riso e dispensa","Pasta","Rigatoni"],["Pasta, riso e dispensa","Pasta","Fusilli"],["Pasta, riso e dispensa","Pasta","Linguine"],["Pasta, riso e dispensa","Pasta","Farfalle"],["Pasta, riso e dispensa","Pasta","Pasta all'uovo"],["Pasta, riso e dispensa","Pasta","Lasagne"],["Pasta, riso e dispensa","Pasta","Pasta integrale"],["Pasta, riso e dispensa","Pasta","Paccheri"],["Pasta, riso e dispensa","Pasta","Bucatini"],["Pasta, riso e dispensa","Pasta","Mezze maniche"],["Pasta, riso e dispensa","Pasta","Orecchiette"],["Pasta, riso e dispensa","Pasta","Tagliatelle"],["Pasta, riso e dispensa","Pasta","Ditalini"],["Pasta, riso e dispensa","Pasta","Pastina"],["Pasta, riso e dispensa","Pasta","Cannelloni"],["Pasta, riso e dispensa","Riso e cereali","Riso Carnaroli"],["Pasta, riso e dispensa","Riso e cereali","Riso Arborio"],["Pasta, riso e dispensa","Riso e cereali","Riso basmati"],["Pasta, riso e dispensa","Riso e cereali","Farro"],["Pasta, riso e dispensa","Riso e cereali","Orzo"],["Pasta, riso e dispensa","Riso e cereali","Couscous"],["Pasta, riso e dispensa","Riso e cereali","Riso parboiled"],["Pasta, riso e dispensa","Riso e cereali","Riso Venere"],["Pasta, riso e dispensa","Riso e cereali","Quinoa"],["Pasta, riso e dispensa","Riso e cereali","Polenta istantanea"],["Pasta, riso e dispensa","Sughi e conserve","Passata di pomodoro"],["Pasta, riso e dispensa","Sughi e conserve","Pelati"],["Pasta, riso e dispensa","Sughi e conserve","Polpa di pomodoro"],["Pasta, riso e dispensa","Sughi e conserve","Concentrato di pomodoro"],["Pasta, riso e dispensa","Sughi e conserve","Pesto"],["Pasta, riso e dispensa","Sughi e conserve","Sugo pronto"],["Pasta, riso e dispensa","Sughi e conserve","Olive"],["Pasta, riso e dispensa","Sughi e conserve","Capperi"],["Pasta, riso e dispensa","Sughi e conserve","Ragù pronto"],["Pasta, riso e dispensa","Sughi e conserve","Pomodori secchi"],["Pasta, riso e dispensa","Sughi e conserve","Carciofini sott'olio"],["Pasta, riso e dispensa","Sughi e conserve","Funghi sott'olio"],["Pasta, riso e dispensa","Sughi e conserve","Giardiniera"],["Pasta, riso e dispensa","Legumi","Ceci"],["Pasta, riso e dispensa","Legumi","Fagioli borlotti"],["Pasta, riso e dispensa","Legumi","Fagioli cannellini"],["Pasta, riso e dispensa","Legumi","Lenticchie"],["Pasta, riso e dispensa","Legumi","Piselli in scatola"],["Pasta, riso e dispensa","Legumi","Mais"],["Pasta, riso e dispensa","Legumi","Fagioli secchi"],["Pasta, riso e dispensa","Legumi","Lenticchie secche"],["Pasta, riso e dispensa","Legumi","Ceci secchi"],["Pasta, riso e dispensa","Legumi","Fave"],["Pasta, riso e dispensa","Condimenti","Olio extravergine"],["Pasta, riso e dispensa","Condimenti","Olio di semi"],["Pasta, riso e dispensa","Condimenti","Aceto di vino"],["Pasta, riso e dispensa","Condimenti","Aceto balsamico"],["Pasta, riso e dispensa","Condimenti","Sale grosso"],["Pasta, riso e dispensa","Condimenti","Sale fino"],["Pasta, riso e dispensa","Condimenti","Pepe"],["Pasta, riso e dispensa","Condimenti","Maionese"],["Pasta, riso e dispensa","Condimenti","Ketchup"],["Pasta, riso e dispensa","Condimenti","Senape"],["Pasta, riso e dispensa","Condimenti","Salsa tonnata"],["Pasta, riso e dispensa","Condimenti","Glassa balsamica"],["Pasta, riso e dispensa","Condimenti","Olio di semi di girasole"],["Pasta, riso e dispensa","Farina e dolci","Farina 00"],["Pasta, riso e dispensa","Farina e dolci","Zucchero"],["Pasta, riso e dispensa","Farina e dolci","Lievito"],["Pasta, riso e dispensa","Farina e dolci","Cacao"],["Pasta, riso e dispensa","Farina e dolci","Vanillina"],["Pasta, riso e dispensa","Farina e dolci","Zucchero a velo"],["Pasta, riso e dispensa","Farina e dolci","Farina 0"],["Pasta, riso e dispensa","Farina e dolci","Farina integrale"],["Pasta, riso e dispensa","Farina e dolci","Lievito di birra"],["Pasta, riso e dispensa","Farina e dolci","Pangrattato"],["Pasta, riso e dispensa","Farina e dolci","Zucchero di canna"],["Pasta, riso e dispensa","Farina e dolci","Gocce di cioccolato"],["Pasta, riso e dispensa","Caffè e tè","Caffè macinato"],["Pasta, riso e dispensa","Caffè e tè","Caffè in capsule"],["Pasta, riso e dispensa","Caffè e tè","Tè"],["Pasta, riso e dispensa","Caffè e tè","Camomilla"],["Pasta, riso e dispensa","Caffè e tè","Tisane"],["Pasta, riso e dispensa","Caffè e tè","Orzo solubile"],["Pasta, riso e dispensa","Caffè e tè","Caffè in grani"],["Pasta, riso e dispensa","Caffè e tè","Caffè in cialde"],["Pasta, riso e dispensa","Caffè e tè","Tè verde"],["Pasta, riso e dispensa","Caffè e tè","Ginseng"],["Spezie e aromi","Spezie","Peperoncino"],["Spezie e aromi","Spezie","Origano"],["Spezie e aromi","Spezie","Noce moscata"],["Spezie e aromi","Spezie","Cannella"],["Spezie e aromi","Spezie","Curry"],["Spezie e aromi","Spezie","Paprika"],["Spezie e aromi","Spezie","Zafferano"],["Spezie e aromi","Spezie","Curcuma"],["Spezie e aromi","Spezie","Cumino"],["Spezie e aromi","Spezie","Pepe nero in grani"],["Spezie e aromi","Spezie","Chiodi di garofano"],["Spezie e aromi","Erbe secche","Rosmarino secco"],["Spezie e aromi","Erbe secche","Salvia secca"],["Spezie e aromi","Erbe secche","Timo secco"],["Spezie e aromi","Erbe secche","Alloro secco"],["Spezie e aromi","Erbe secche","Prezzemolo secco"],["Spezie e aromi","Erbe secche","Basilico secco"],["Spezie e aromi","Erbe secche","Erbe di Provenza"],["Spezie e aromi","Brodi e insaporitori","Dado"],["Spezie e aromi","Brodi e insaporitori","Dado vegetale"],["Spezie e aromi","Brodi e insaporitori","Brodo pronto"],["Spezie e aromi","Brodi e insaporitori","Preparato granulare"],["Spezie e aromi","Brodi e insaporitori","Salsa di soia"],["Spezie e aromi","Brodi e insaporitori","Sale aromatizzato"],["Bio e senza glutine","Senza glutine","Pasta senza glutine"],["Bio e senza glutine","Senza glutine","Pane senza glutine"],["Bio e senza glutine","Senza glutine","Biscotti senza glutine"],["Bio e senza glutine","Senza glutine","Farina senza glutine"],["Bio e senza glutine","Senza glutine","Crackers senza glutine"],["Bio e senza glutine","Senza glutine","Pizza senza glutine"],["Bio e senza glutine","Vegetale","Tofu"],["Bio e senza glutine","Vegetale","Seitan"],["Bio e senza glutine","Vegetale","Tempeh"],["Bio e senza glutine","Vegetale","Burger vegetali"],["Bio e senza glutine","Vegetale","Bevanda di soia"],["Bio e senza glutine","Vegetale","Bevanda d'avena"],["Bio e senza glutine","Vegetale","Bevanda di mandorla"],["Bio e senza glutine","Vegetale","Yogurt di soia"],["Bio e senza glutine","Bio","Uova bio"],["Bio e senza glutine","Bio","Latte bio"],["Bio e senza glutine","Bio","Pasta bio"],["Bio e senza glutine","Bio","Frutta bio"],["Bio e senza glutine","Bio","Verdura bio"],["Bio e senza glutine","Bio","Olio bio"],["Surgelati","Verdure surgelate","Piselli surgelati"],["Surgelati","Verdure surgelate","Spinaci surgelati"],["Surgelati","Verdure surgelate","Minestrone"],["Surgelati","Verdure surgelate","Verdure grigliate"],["Surgelati","Verdure surgelate","Patatine fritte"],["Surgelati","Verdure surgelate","Fagiolini surgelati"],["Surgelati","Verdure surgelate","Broccoli surgelati"],["Surgelati","Verdure surgelate","Carciofi surgelati"],["Surgelati","Verdure surgelate","Funghi surgelati"],["Surgelati","Piatti pronti","Pizza surgelata"],["Surgelati","Piatti pronti","Lasagne surgelate"],["Surgelati","Piatti pronti","Sofficini"],["Surgelati","Piatti pronti","Gnocchi surgelati"],["Surgelati","Piatti pronti","Cordon bleu"],["Surgelati","Piatti pronti","Hamburger surgelati"],["Surgelati","Piatti pronti","Risotto surgelato"],["Surgelati","Piatti pronti","Crocchette di patate"],["Surgelati","Piatti pronti","Anelli di cipolla"],["Surgelati","Gelati","Gelato in vaschetta"],["Surgelati","Gelati","Coni gelato"],["Surgelati","Gelati","Ghiaccioli"],["Surgelati","Gelati","Semifreddo"],["Surgelati","Gelati","Tartufo gelato"],["Surgelati","Gelati","Biscotti gelato"],["Bevande","Acqua","Acqua naturale"],["Bevande","Acqua","Acqua frizzante"],["Bevande","Acqua","Acqua leggermente frizzante"],["Bevande","Bibite e succhi","Coca-Cola"],["Bevande","Bibite e succhi","Aranciata"],["Bevande","Bibite e succhi","Tè freddo"],["Bevande","Bibite e succhi","Succo di frutta"],["Bevande","Bibite e succhi","Spremuta"],["Bevande","Bibite e succhi","Acqua tonica"],["Bevande","Bibite e succhi","Coca-Cola zero"],["Bevande","Bibite e succhi","Gassosa"],["Bevande","Bibite e succhi","Chinotto"],["Bevande","Bibite e succhi","Bevanda energetica"],["Bevande","Bibite e succhi","Sciroppo"],["Bevande","Vino e birra","Vino rosso"],["Bevande","Vino e birra","Vino bianco"],["Bevande","Vino e birra","Prosecco"],["Bevande","Vino e birra","Birra"],["Bevande","Vino e birra","Birra analcolica"],["Bevande","Vino e birra","Vino rosato"],["Bevande","Vino e birra","Spumante"],["Bevande","Liquori","Amaro"],["Bevande","Liquori","Limoncello"],["Bevande","Liquori","Grappa"],["Bevande","Liquori","Aperitivo"],["Bevande","Liquori","Vermouth"],["Bevande","Liquori","Liquore"],["Casa e pulizia","Bucato","Detersivo lavatrice"],["Casa e pulizia","Bucato","Ammorbidente"],["Casa e pulizia","Bucato","Smacchiatore"],["Casa e pulizia","Bucato","Candeggina"],["Casa e pulizia","Bucato","Detersivo capi delicati"],["Casa e pulizia","Bucato","Detersivo in capsule"],["Casa e pulizia","Bucato","Profumatore bucato"],["Casa e pulizia","Bucato","Acchiappacolore"],["Casa e pulizia","Bucato","Anticalcare lavatrice"],["Casa e pulizia","Piatti","Detersivo piatti"],["Casa e pulizia","Piatti","Pastiglie lavastoviglie"],["Casa e pulizia","Piatti","Brillantante"],["Casa e pulizia","Piatti","Sale lavastoviglie"],["Casa e pulizia","Piatti","Spugne"],["Casa e pulizia","Piatti","Pagliette"],["Casa e pulizia","Piatti","Pulisci lavastoviglie"],["Casa e pulizia","Superfici","Sgrassatore"],["Casa e pulizia","Superfici","Anticalcare"],["Casa e pulizia","Superfici","Detergente pavimenti"],["Casa e pulizia","Superfici","Detergente vetri"],["Casa e pulizia","Superfici","Gel WC"],["Casa e pulizia","Superfici","Disinfettante superfici"],["Casa e pulizia","Superfici","Salviette pulizia"],["Casa e pulizia","Superfici","Panni in microfibra"],["Casa e pulizia","Superfici","Alcool denaturato"],["Casa e pulizia","Superfici","Ammoniaca"],["Casa e pulizia","Superfici","Lucidante mobili"],["Casa e pulizia","Carta e sacchetti","Carta igienica"],["Casa e pulizia","Carta e sacchetti","Carta da cucina"],["Casa e pulizia","Carta e sacchetti","Tovaglioli"],["Casa e pulizia","Carta e sacchetti","Fazzoletti"],["Casa e pulizia","Carta e sacchetti","Sacchi spazzatura"],["Casa e pulizia","Carta e sacchetti","Pellicola"],["Casa e pulizia","Carta e sacchetti","Alluminio"],["Casa e pulizia","Carta e sacchetti","Carta forno"],["Casa e pulizia","Carta e sacchetti","Sacchetti umido"],["Casa e pulizia","Carta e sacchetti","Sacchetti gelo"],["Casa e pulizia","Carta e sacchetti","Fazzoletti di carta in scatola"],["Casa e varie","Elettrico","Pile AA"],["Casa e varie","Elettrico","Pile AAA"],["Casa e varie","Elettrico","Pile a bottone"],["Casa e varie","Elettrico","Lampadine"],["Casa e varie","Elettrico","Prolunga"],["Casa e varie","Elettrico","Multipresa"],["Casa e varie","Cucina e tavola","Stuzzicadenti"],["Casa e varie","Cucina e tavola","Spiedini di legno"],["Casa e varie","Cucina e tavola","Piatti di plastica"],["Casa e varie","Cucina e tavola","Bicchieri di plastica"],["Casa e varie","Cucina e tavola","Posate usa e getta"],["Casa e varie","Cucina e tavola","Tovaglia di carta"],["Casa e varie","Cucina e tavola","Vaschette di alluminio"],["Casa e varie","Accessori","Candele"],["Casa e varie","Accessori","Fiammiferi"],["Casa e varie","Accessori","Accendino"],["Casa e varie","Accessori","Guanti in lattice"],["Casa e varie","Accessori","Guanti per pulizie"],["Casa e varie","Accessori","Scope e palette"],["Casa e varie","Accessori","Mocio"],["Casa e varie","Insetti e odori","Insetticida"],["Casa e varie","Insetti e odori","Zampironi"],["Casa e varie","Insetti e odori","Antitarme"],["Casa e varie","Insetti e odori","Deodorante ambiente"],["Casa e varie","Insetti e odori","Assorbiumidità"],["Igiene personale","Corpo","Bagnoschiuma"],["Igiene personale","Corpo","Sapone liquido"],["Igiene personale","Corpo","Deodorante"],["Igiene personale","Corpo","Docciaschiuma"],["Igiene personale","Corpo","Saponetta"],["Igiene personale","Corpo","Gel igienizzante mani"],["Igiene personale","Corpo","Salviette umidificate"],["Igiene personale","Capelli","Shampoo"],["Igiene personale","Capelli","Balsamo"],["Igiene personale","Capelli","Shampoo antiforfora"],["Igiene personale","Capelli","Spazzola"],["Igiene personale","Capelli","Pettine"],["Igiene personale","Bocca","Dentifricio"],["Igiene personale","Bocca","Spazzolino"],["Igiene personale","Bocca","Collutorio"],["Igiene personale","Bocca","Filo interdentale"],["Igiene personale","Bocca","Testine spazzolino elettrico"],["Igiene personale","Bocca","Scovolini"],["Igiene personale","Varie","Rasoi"],["Igiene personale","Varie","Schiuma da barba"],["Igiene personale","Varie","Cotton fioc"],["Igiene personale","Varie","Dischetti di cotone"],["Igiene personale","Varie","Assorbenti"],["Igiene personale","Varie","Dopobarba"],["Igiene personale","Varie","Lamette"],["Igiene personale","Varie","Salvaslip"],["Igiene personale","Varie","Forbicine e lima"],["Profumeria","Profumi","Profumo"],["Profumeria","Profumi","Eau de toilette"],["Profumeria","Profumi","Acqua di colonia"],["Profumeria","Profumi","Deodorante profumato"],["Profumeria","Creme viso","Crema idratante viso"],["Profumeria","Creme viso","Crema antirughe"],["Profumeria","Creme viso","Contorno occhi"],["Profumeria","Creme viso","Latte detergente"],["Profumeria","Creme viso","Struccante"],["Profumeria","Creme viso","Tonico"],["Profumeria","Creme viso","Detergente viso"],["Profumeria","Creme viso","Maschera viso"],["Profumeria","Corpo e mani","Crema mani"],["Profumeria","Corpo e mani","Crema corpo idratante"],["Profumeria","Corpo e mani","Olio corpo"],["Profumeria","Corpo e mani","Burrocacao"],["Profumeria","Corpo e mani","Scrub"],["Profumeria","Corpo e mani","Crema piedi"],["Profumeria","Trucco","Mascara"],["Profumeria","Trucco","Rossetto"],["Profumeria","Trucco","Fondotinta"],["Profumeria","Trucco","Cipria"],["Profumeria","Trucco","Matita occhi"],["Profumeria","Trucco","Smalto"],["Profumeria","Trucco","Solvente per unghie"],["Profumeria","Trucco","Ombretto"],["Profumeria","Trucco","Correttore"],["Profumeria","Trucco","Lucidalabbra"],["Profumeria","Capelli","Tinta per capelli"],["Profumeria","Capelli","Maschera per capelli"],["Profumeria","Capelli","Lacca"],["Profumeria","Capelli","Gel per capelli"],["Profumeria","Capelli","Schiuma per capelli"],["Profumeria","Capelli","Olio per capelli"],["Profumeria","Sole","Protezione solare viso"],["Profumeria","Sole","Doposole"],["Profumeria","Sole","Autoabbronzante"],["Profumeria","Sole","Crema solare corpo"],["Profumeria","Sole","Protezione solare bambini"],["Animali","Cane","Crocchette cane"],["Animali","Cane","Umido cane"],["Animali","Cane","Snack cane"],["Animali","Cane","Ossi da masticare"],["Animali","Cane","Sacchetti igienici"],["Animali","Cane","Antiparassitario cane"],["Animali","Gatto","Crocchette gatto"],["Animali","Gatto","Umido gatto"],["Animali","Gatto","Snack gatto"],["Animali","Gatto","Lettiera"],["Animali","Gatto","Antiparassitario gatto"],["Animali","Altri animali","Mangime uccelli"],["Animali","Altri animali","Mangime pesci"],["Animali","Altri animali","Fieno"],["Animali","Altri animali","Lettiera roditori"],["Farmacia","Farmaci da banco","Paracetamolo"],["Farmacia","Farmaci da banco","Ibuprofene"],["Farmacia","Farmaci da banco","Antistaminico"],["Farmacia","Farmaci da banco","Sciroppo per la tosse"],["Farmacia","Farmaci da banco","Spray nasale"],["Farmacia","Farmaci da banco","Collirio"],["Farmacia","Farmaci da banco","Antiacido"],["Farmacia","Farmaci da banco","Pastiglie per la gola"],["Farmacia","Farmaci da banco","Gocce per le orecchie"],["Farmacia","Medicazione","Cerotti"],["Farmacia","Medicazione","Garze"],["Farmacia","Medicazione","Disinfettante"],["Farmacia","Medicazione","Acqua ossigenata"],["Farmacia","Medicazione","Bende"],["Farmacia","Medicazione","Cerotti per vesciche"],["Farmacia","Medicazione","Ghiaccio istantaneo"],["Farmacia","Medicazione","Cotone idrofilo"],["Farmacia","Medicazione","Pomata per le ferite"],["Farmacia","Integratori","Vitamina C"],["Farmacia","Integratori","Vitamina D"],["Farmacia","Integratori","Magnesio e potassio"],["Farmacia","Integratori","Fermenti lattici"],["Farmacia","Integratori","Multivitaminico"],["Farmacia","Integratori","Omega 3"],["Farmacia","Integratori","Ferro"],["Farmacia","Varie","Termometro"],["Farmacia","Varie","Mascherine"],["Farmacia","Varie","Repellente zanzare"],["Farmacia","Varie","Pomata dopopuntura"],["Farmacia","Varie","Soluzione fisiologica"],["Farmacia","Varie","Test antigenico"]];
})();
