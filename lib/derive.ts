import { consiglioPer } from "./consigliere";
import type {
  AlertFeedItem,
  Appuntamenti,
  Automazioni,
  CheckDerivato,
  ClienteDerivato,
  ConfigCliente,
  DashboardData,
  Esito,
  Opportunita,
  PuntoStorico,
  RigaLog,
  Risultato,
} from "./types";

// ─────────────────────────────────────────────────────────────
// Logica di derivazione: da (config + log grezzi) → modello UI
// Nessuno stato scritto: pura trasformazione in lettura.
// ─────────────────────────────────────────────────────────────

const RANK: Record<Esito, number> = { OK: 0, WARNING: 1, CRITICO: 2 };

// Finestra dell'"ultimo giro": un check conta per lo STATO/colore solo se cade
// entro questo intervallo dall'esecuzione più recente del cliente. I due
// workflow del mattino (Meta ~8:00 e sentinella-ghl ~8:10) rientrano nella
// stessa finestra; un CRITICO di un giorno precedente (~24h prima) resta fuori,
// così non "resta acceso". Il colore rispecchia l'allerta di stamattina, non
// stati passati. I VALORI (spesa, lead, CRM…) restano invece l'ultimo dato noto.
const FRESH_WINDOW_MS = 20 * 60 * 60 * 1000; // 20 ore

export function peggiore(a: Esito, b: Esito): Esito {
  return RANK[a] >= RANK[b] ? a : b;
}

// Parsing numerico tollerante: "96€" → 96 ; "15,4" → 15.4 ; "" → null
export function parseNum(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  // Normalizza la virgola decimale italiana, poi estrai il primo numero
  const match = String(raw).replace(",", ".").match(/-?\d+(\.\d+)?/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

// Chiave-giorno robusta da un timestamp dello Sheet
export function dayKey(ts: string): string {
  const d = parseTs(ts);
  if (!d) {
    // fallback: prendi i primi 10 caratteri se sembra una data
    return String(ts).slice(0, 10);
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function parseTs(ts: string): Date | null {
  if (!ts) return null;
  const s = String(ts).trim();
  // Difesa: se una cella-data torna come numero serial di Google Sheets
  // (giorni dal 1899-12-30), convertilo. Soglia alta per non toccare i piccoli
  // interi (che sono conteggi, non date).
  if (/^\d+(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial > 30000) return new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
    // Un intero piccolo è un conteggio, non un timestamp: non lasciarlo cadere
    // su `new Date()`, che ne ricaverebbe una data spazzatura.
    return null;
  }
  // Accetta "2026-08-11 08:00:00", ISO, e con la T
  const normalized = s.replace(" ", "T");
  let d = new Date(normalized);
  if (isNaN(d.getTime())) d = new Date(ts);
  return isNaN(d.getTime()) ? null : d;
}

function tsValue(ts: string): number {
  const d = parseTs(ts);
  return d ? d.getTime() : 0;
}

// Ricava il numero di campagne CON PROBLEMI dal valore del check campagne_issues.
// La Sentinella scrive nel formato "attive/problemi" (es. "1/0", "6/2"): il dato
// che ci interessa è il secondo numero. Se arriva un numero singolo, lo si
// interpreta già come conteggio dei problemi.
function problemiDaValore(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const coppia = String(raw).match(/(\d+)\s*[/|-]\s*(\d+)/);
  if (coppia) return Number(coppia[2]);
  const singolo = String(raw).match(/-?\d+/);
  return singolo ? Number(singolo[0]) : null;
}

interface DeriveOptions {
  fonte: "reale" | "mock";
}

export function deriveDashboard(
  config: ConfigCliente[],
  log: RigaLog[],
  opts: DeriveOptions = { fonte: "reale" }
): DashboardData {
  const configByName = new Map<string, ConfigCliente>();
  for (const c of config) configByName.set(c.cliente.trim(), c);

  // Raggruppa il log per cliente
  const logByCliente = new Map<string, RigaLog[]>();
  for (const r of log) {
    const key = r.cliente?.trim();
    if (!key) continue;
    if (!logByCliente.has(key)) logByCliente.set(key, []);
    logByCliente.get(key)!.push(r);
  }

  // La tab `config` è la fonte di verità su QUALI clienti esistono: mostriamo
  // solo i clienti presenti in config. Se rimuovi un cliente da config sparisce
  // dalla dashboard, anche se nella tab `log` (append-only) restano le sue righe
  // storiche — che teniamo comunque per lo storico interno.
  const nomi = new Set<string>(config.map((c) => c.cliente.trim()));

  const clienti: ClienteDerivato[] = [];
  // Allarmi calcolati dalla Centrale (non presenti nel log), per il feed
  const sintetici: { cliente: string; check: CheckDerivato }[] = [];
  // Durata degli alert ancora aperti, per cliente+check (usata dal feed)
  const durataPerCheck = new Map<string, number>();

  for (const nome of nomi) {
    const cfg = configByName.get(nome) ?? null;
    const righe = (logByCliente.get(nome) ?? []).slice();

    // Timestamp dell'ultima esecuzione (globale) per questo cliente.
    let ultimoTs: string | null = null;
    for (const r of righe) {
      if (ultimoTs === null || tsValue(r.timestamp) > tsValue(ultimoTs)) {
        ultimoTs = r.timestamp;
      }
    }

    // Stato corrente = riga PIÙ RECENTE per ogni tipo di check, tra TUTTE le
    // righe del cliente (non solo quelle dell'ultimo giorno). Così se i due
    // workflow (Meta ~8:00 e sentinella-ghl ~8:10, o run manuali) girano a orari
    // o giorni diversi, i dati CRM non spariscono quando viene eseguito solo Meta.
    const perCheck = new Map<string, RigaLog>();
    for (const r of righe) {
      const ex = perCheck.get(r.check);
      if (!ex || tsValue(r.timestamp) > tsValue(ex.timestamp)) perCheck.set(r.check, r);
    }
    const righeUltima = Array.from(perCheck.values());

    const checks: CheckDerivato[] = righeUltima.map((r) => ({
      check: r.check,
      valore: r.valore,
      baseline: r.baseline,
      esito: r.esito,
      dettaglio: r.dettaglio,
      alert_inviato: r.alert_inviato,
      azione_consigliata: r.azione_consigliata,
      timestamp: r.timestamp,
    }));

    // Un check appartiene all'"ultimo giro" (e quindi conta per il colore) se il
    // suo timestamp cade entro la finestra dall'esecuzione più recente del
    // cliente. La riga più recente è per definizione fresca (Δ=0), quindi c'è
    // sempre almeno un check a governare lo stato.
    const ultimoMs = ultimoTs ? tsValue(ultimoTs) : 0;
    const isFresh = (c: { timestamp: string }): boolean =>
      ultimoMs > 0 && ultimoMs - tsValue(c.timestamp) <= FRESH_WINDOW_MS;

    // Per i clienti col monitoraggio CRM, il conteggio lead di Meta (volume_lead)
    // è solo informativo: Meta sottostima i lead, quindi non deve far scattare lo
    // stato del cliente. È il check CRM (ghl_lead), coi lead reali, a governare la
    // salute dei lead. Senza CRM, volume_lead conta come prima.
    const hasCrmLead = checks.some((c) => c.check === "ghl_lead");

    // Integrazione Meta → CRM (calcolata qui, non scritta dalla Sentinella):
    // Meta registra lead negli ultimi 7 giorni ma nel CRM ne arrivano pochi o
    // nessuno = il collegamento modulo → GHL è interrotto. Si confrontano solo
    // dati freschi di entrambi i lati, sulla stessa finestra di 7 giorni.
    const integrazione = checkIntegrazione(
      checks.find((c) => c.check === "volume_lead"),
      checks.find((c) => c.check === "ghl_lead"),
      isFresh
    );
    if (integrazione) {
      checks.push(integrazione);
      if (integrazione.esito !== "OK") sintetici.push({ cliente: nome, check: integrazione });
    }
    // Segna i check dell'ultimo giro: gli altri sono dati vecchi, da non colorare
    for (const c of checks) c.fresco = isFresh(c);

    const esitoEff = (c: { check: string; esito: Esito }): Esito =>
      hasCrmLead && c.check === "volume_lead" ? "OK" : c.esito;

    // Esito peggiore dell'ultimo giro (solo check freschi): il colore rispecchia
    // l'allerta più recente, non un CRITICO rimasto da run precedenti.
    let esito: Esito = "OK";
    for (const c of checks) if (isFresh(c)) esito = peggiore(esito, esitoEff(c));

    // Check peggiore (per la riga stato nella card) — anch'esso tra i soli freschi
    let checkPeggiore: CheckDerivato | null = null;
    for (const c of checks) {
      if (!isFresh(c)) continue;
      // A parità di gravità vince l'integrazione: spiega la causa, non il sintomo
      const piuGrave = !checkPeggiore || RANK[esitoEff(c)] > RANK[esitoEff(checkPeggiore)];
      const pariMaCausa =
        checkPeggiore != null &&
        c.check === "integrazione_crm" &&
        RANK[esitoEff(c)] === RANK[esitoEff(checkPeggiore)];
      if (piuGrave || pariMaCausa) {
        checkPeggiore = c;
      }
    }
    // Se tutto OK, mostra un check informativo: col CRM preferisci i lead reali,
    // altrimenti il volume Meta o lo stato campagne.
    if (checkPeggiore && esito === "OK") {
      checkPeggiore =
        (hasCrmLead ? checks.find((c) => c.check === "ghl_lead") : undefined) ??
        checks.find((c) => c.check === "volume_lead") ??
        checks.find((c) => c.check === "campagne_issues") ??
        checkPeggiore;
    }

    // Da quanti giorni il cliente è in allarme alla gravità attuale. Un giorno
    // "conta" se il suo esito peggiore è almeno quello di oggi (critico da N
    // giorni = critico per N giorni di fila). I giorni senza esecuzione non
    // interrompono la serie; un giorno con esecuzione e tutto OK sì.
    const giorniRun = giorniDiEsecuzione(righe);
    const peggioreDelGiorno = new Map<string, Esito>();
    for (const r of righe) {
      const g = dayKey(r.timestamp);
      peggioreDelGiorno.set(g, peggiore(peggioreDelGiorno.get(g) ?? "OK", esitoEff(r)));
    }
    const giorniAllarme =
      esito === "OK"
        ? null
        : durataAllarme(giorniRun, (g) => RANK[peggioreDelGiorno.get(g) ?? "OK"] >= RANK[esito]);

    // Stessa misura per ogni alert ancora aperto (check fresco e non OK), per il
    // feed. Un check assente in un giorno di esecuzione vale OK: alcuni (es.
    // zero_lead_spesa) scrivono una riga solo quando scattano.
    for (const c of checks) {
      if (c.esito === "OK" || !isFresh(c)) continue;
      const delCheck = new Map<string, Esito>();
      for (const r of righe) {
        if (r.check !== c.check) continue;
        const g = dayKey(r.timestamp);
        delCheck.set(g, peggiore(delCheck.get(g) ?? "OK", r.esito));
      }
      durataPerCheck.set(
        chiaveAlert(nome, c.check),
        durataAllarme(giorniRun, (g) => RANK[delCheck.get(g) ?? "OK"] >= RANK[c.esito])
      );
    }

    // Storico giornaliero (fino a 30 giorni) per grafico e aggregazioni
    const storico = buildStorico(righe);

    // Mini-stat "ieri" (ultime 24h) dall'ultima esecuzione
    const spesaIeri = parseNum(
      righeUltima.find((r) => r.check === "spesa_giorno")?.valore
    );
    const leadIeri = parseNum(
      righeUltima.find((r) => r.check === "volume_lead")?.valore
    );

    // CPL 24h = spesa ieri ÷ lead ieri: SEMPRE coerente con le card Spesa e Lead
    // mostrate accanto. Non usiamo il valore del check `cpl` (che può divergere:
    // riga di un'altra esecuzione o conteggio lead diverso). Le aggregazioni
    // 7g/30g sono calcolate lato UI come somma(spesa)/somma(lead).
    const cpl =
      spesaIeri != null && leadIeri != null && leadIeri > 0
        ? spesaIeri / leadIeri
        : null;

    // Campagne con problemi: dal valore "attive/problemi" si legge il 2° numero.
    const campRiga = righeUltima.find((r) => r.check === "campagne_issues");
    const campagneProblemi = campRiga ? problemiDaValore(campRiga.valore) : null;

    // CRM (GoHighLevel): lead reali ultimi 7gg dal check `ghl_lead` (contatti col tag lead).
    const ghlRiga = righeUltima.find((r) => r.check === "ghl_lead");
    const leadCrm = ghlRiga ? parseNum(ghlRiga.valore) : null;
    // Il valore CRM resta visibile (ultimo dato noto), ma il suo colore/allarme
    // scatta solo se la riga è dell'ultimo giro: niente rosso da run passati.
    const leadCrmEsito = ghlRiga ? (isFresh(ghlRiga) ? ghlRiga.esito : "OK") : null;

    // Serie giornaliera dei lead CRM → agganciata ai punti dello storico per data
    // Ogni riga ghl_lead copre i 7 giorni prima del suo giro: unendo tutte le
    // righe del log si ricostruiscono fino a 30 giorni (le più recenti vincono).
    const serieCrm = new Map<string, number>();
    const righeGhl = righe
      .filter((r) => r.check === "ghl_lead" && r.serie_crm)
      .sort((a, b) => tsValue(a.timestamp) - tsValue(b.timestamp));
    for (const r of righeGhl) {
      for (const [g, n] of parseSerieCrm(r.serie_crm)) serieCrm.set(g, n);
    }
    if (serieCrm.size > 0) {
      for (const p of storico) {
        const n = serieCrm.get(p.giorno);
        if (n != null) p.leadCrm = n;
      }
    }

    // Salute tecnica automazioni GHL (check ghl_automazioni, valore "attivi/bozze")
    const autoRiga = righeUltima.find((r) => r.check === "ghl_automazioni");
    const automazioni = autoRiga ? parseAutomazioni(autoRiga) : null;

    // Opportunità / pipeline (check ghl_opportunita, numeri in serie_crm)
    const oppRiga = righeUltima.find((r) => r.check === "ghl_opportunita");
    const opportunita = oppRiga ? parseOpportunita(oppRiga) : null;

    // Acquisti dal Pixel (check `acquisti`, solo clienti e-commerce). La serie
    // giornaliera in serie_crm ("giorno:acquisti:valore") completa lo storico:
    // così il grafico ha gli acquisti anche dei giorni prima del primo check.
    const acqRiga = righeUltima.find((r) => r.check === "acquisti");
    const haAcquisti = acqRiga != null;
    const acquistiIeri = acqRiga ? parseNum(acqRiga.valore) : null;
    const valoreAcquistiIeri = acqRiga ? parseNum(acqRiga.baseline) : null;
    const cpa =
      spesaIeri != null && acquistiIeri != null && acquistiIeri > 0
        ? spesaIeri / acquistiIeri
        : null;
    const serieAcq = parseSerieAcquisti(acqRiga?.serie_crm);
    if (haAcquisti) {
      for (const p of storico) {
        const s = serieAcq.get(p.giorno);
        if (s) {
          p.acquisti = s.n;
          if (s.valore != null) p.valoreAcquisti = s.valore;
        } else if (p.acquisti == null) {
          p.acquisti = 0;
        }
      }
    }
    // Cliente e-commerce: acquisti presenti e nessun lead (Meta né CRM) in 30gg
    const leadTot = storico.reduce((s, p) => s + p.lead + (p.leadCrm ?? 0), 0);
    const risultato: Risultato =
      haAcquisti && leadTot === 0 && !leadCrm ? "acquisti" : "lead";
    // Cliente e-commerce in salute: la riga di stato racconta gli acquisti,
    // non un "Volume lead: 0" che per lui non significa nulla.
    if (risultato === "acquisti" && esito === "OK") {
      checkPeggiore = checks.find((c) => c.check === "acquisti") ?? checkPeggiore;
    }

    // Appuntamenti (check ghl_appuntamenti, numeri in serie_crm)
    // Tutto a zero = calendario GHL non usato (molti clienti fissano gli
    // appuntamenti altrove): null, così il Funnel non segnala una falsa
    // rottura "Lead → Appuntamenti" e il riquadro non compare.
    const appRiga = righeUltima.find((r) => r.check === "ghl_appuntamenti");
    const appParsed = appRiga ? parseAppuntamenti(appRiga) : null;
    const appuntamenti =
      appParsed && (appParsed.prossimi > 0 || appParsed.prenotati7 > 0 || appParsed.noshow7 > 0)
        ? appParsed
        : null;

    clienti.push({
      cliente: nome,
      attivo: cfg ? cfg.attivo : true,
      config: cfg,
      esito,
      giorniAllarme,
      ultimoTimestamp: ultimoTs,
      checks,
      checkPeggiore,
      spesaIeri,
      leadIeri,
      cpl,
      acquistiIeri,
      valoreAcquistiIeri,
      cpa,
      haAcquisti,
      risultato,
      campagneProblemi,
      leadCrm,
      leadCrmEsito,
      automazioni,
      opportunita,
      appuntamenti,
      storico,
    });
  }

  // Ordinamento: attivi prima (per gravità desc, poi nome), inattivi in fondo
  clienti.sort((a, b) => {
    if (a.attivo !== b.attivo) return a.attivo ? -1 : 1;
    if (a.attivo) {
      const d = RANK[b.esito] - RANK[a.esito];
      if (d !== 0) return d;
    }
    return a.cliente.localeCompare(b.cliente, "it");
  });

  // Ultima esecuzione globale = timestamp più recente in assoluto
  let ultimaEsecuzione: string | null = null;
  for (const r of log) {
    if (ultimaEsecuzione === null || tsValue(r.timestamp) > tsValue(ultimaEsecuzione)) {
      ultimaEsecuzione = r.timestamp;
    }
  }

  // Contatori (solo clienti attivi)
  let nCritici = 0;
  let nWarning = 0;
  for (const c of clienti) {
    if (!c.attivo) continue;
    if (c.esito === "CRITICO") nCritici++;
    else if (c.esito === "WARNING") nWarning++;
  }

  // Feed alert = righe con esito != OK, timestamp desc. Solo clienti in config:
  // gli alert storici di un cliente rimosso non devono restare nel feed.
  // La durata ("da N giorni") va solo sulla riga più recente di un alert ancora
  // aperto: le righe precedenti della stessa serie restano storia.
  const conDurata = new Set<string>();
  const feedLog: AlertFeedItem[] = log
    .filter((r) => r.esito && r.esito !== "OK" && nomi.has(r.cliente?.trim()))
    .sort((a, b) => tsValue(b.timestamp) - tsValue(a.timestamp))
    .slice(0, 200)
    .map((r) => {
      const chiave = chiaveAlert(r.cliente.trim(), r.check);
      let giorniAllarme: number | undefined;
      if (!conDurata.has(chiave) && durataPerCheck.has(chiave)) {
        conDurata.add(chiave);
        giorniAllarme = durataPerCheck.get(chiave);
      }
      return {
        timestamp: r.timestamp,
        cliente: r.cliente,
        check: r.check,
        esito: r.esito,
        dettaglio: r.dettaglio,
        alert_inviato: r.alert_inviato,
        // Consiglio: quello scritto dalla Sentinella se presente, altrimenti il
        // fallback del Consigliere in base al tipo di check.
        azione_consigliata:
          r.azione_consigliata && r.azione_consigliata.trim()
            ? r.azione_consigliata
            : consiglioPer(r.check, r.esito),
        giorniAllarme,
      };
    });
  const feed: AlertFeedItem[] = [
    ...sintetici.map(({ cliente, check }) => ({
      timestamp: check.timestamp,
      cliente,
      check: check.check,
      esito: check.esito,
      dettaglio: check.dettaglio,
      alert_inviato: false,
      azione_consigliata: consiglioPer(check.check, check.esito),
    })),
    ...feedLog,
  ].sort((a, b) => tsValue(b.timestamp) - tsValue(a.timestamp));

  return {
    clienti,
    ultimaEsecuzione,
    nCritici,
    nWarning,
    feed,
    fonte: opts.fonte,
  };
}

// Lead Meta degli ultimi 7 giorni, dal dettaglio di volume_lead
// ("Lead ultimi 7gg: 23 vs ~29 attesi" oppure "Lead ieri: 0 · ultimi 7gg: 2").
export function leadMeta7(dettaglio: string | undefined): number | null {
  const m = String(dettaglio ?? "").match(/ultimi\s+7gg:\s*(\d+)/i);
  return m ? Number(m[1]) : null;
}

// Soglie: almeno 5 lead su Meta in 7 giorni per giudicare (sotto è rumore).
const MIN_LEAD_INTEGRAZIONE = 5;

function checkIntegrazione(
  meta: CheckDerivato | undefined,
  crm: CheckDerivato | undefined,
  isFresh: (c: { timestamp: string }) => boolean
): CheckDerivato | null {
  if (!meta || !crm || !isFresh(meta) || !isFresh(crm)) return null;
  const m = leadMeta7(meta.dettaglio);
  const c = parseNum(crm.valore);
  if (m == null || c == null || m < MIN_LEAD_INTEGRAZIONE) return null;
  let esito: Esito = "OK";
  let dettaglio = `Meta ${m} lead in 7 giorni, CRM ${c}: i lead arrivano in GHL`;
  if (c === 0) {
    esito = "CRITICO";
    dettaglio = `Meta ha registrato ${m} lead in 7 giorni ma nel CRM non ne è arrivato nessuno: il collegamento modulo → GHL è interrotto`;
  } else if (c < m * 0.5) {
    esito = "WARNING";
    dettaglio = `Meta ha registrato ${m} lead in 7 giorni, nel CRM ne sono arrivati ${c}: più della metà si perde fra il modulo e GHL`;
  }
  const ts = tsValue(meta.timestamp) >= tsValue(crm.timestamp) ? meta.timestamp : crm.timestamp;
  return {
    check: "integrazione_crm",
    valore: `${c}/${m}`,
    baseline: String(m),
    esito,
    dettaglio,
    alert_inviato: false,
    timestamp: ts,
  };
}

function chiaveAlert(cliente: string, check: string): string {
  return `${cliente}|${check}`;
}

// Giorni (YYYY-MM-DD) in cui la Sentinella ha scritto almeno una riga per il
// cliente, dal più recente al più vecchio.
function giorniDiEsecuzione(righe: RigaLog[]): string[] {
  return Array.from(new Set(righe.map((r) => dayKey(r.timestamp)))).sort().reverse();
}

// Durata in giorni di calendario della serie di giorni in allarme che termina
// all'ultima esecuzione: 0 = solo oggi, 1 = da ieri, ecc. `giorniDesc` sono i
// giorni di esecuzione (più recente per primo): un giorno senza esecuzione non
// interrompe la serie, un giorno eseguito e non in allarme sì.
export function durataAllarme(
  giorniDesc: string[],
  inAllarme: (giorno: string) => boolean
): number {
  if (giorniDesc.length === 0) return 0;
  let inizio = giorniDesc[0];
  for (const g of giorniDesc) {
    if (!inAllarme(g)) break;
    inizio = g;
  }
  const ms = Date.parse(`${giorniDesc[0]}T00:00:00Z`) - Date.parse(`${inizio}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

// Parsa il check ghl_automazioni: valore "attivi/bozze", nomi bozze dal dettaglio
// (dopo "in bozza:"). Es. valore "11/1", dettaglio "12 automazioni · 1 in bozza: Ads X".
function parseAutomazioni(r: RigaLog): Automazioni {
  const m = String(r.valore).match(/(\d+)\s*\/\s*(\d+)/);
  const attivi = m ? Number(m[1]) : 0;
  const bozze = m ? Number(m[2]) : 0;
  const dopo = String(r.dettaglio).split(/in bozza:\s*/i)[1];
  return { attivi, bozze, nomiBozze: dopo ? dopo.trim() : "" };
}

// Parsa una stringa "chiave:valore,chiave:valore" in una mappa
function parseKV(raw?: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const part of String(raw ?? "").split(",")) {
    const [k, v] = part.split(":");
    if (k && v !== undefined) m.set(k.trim(), Number(v));
  }
  return m;
}

// Parsa il check ghl_appuntamenti (numeri in serie_crm)
function parseAppuntamenti(r: RigaLog): Appuntamenti | null {
  const kv = parseKV(r.serie_crm);
  if (kv.size === 0) return null;
  return {
    prossimi: kv.get("prossimi") ?? 0,
    prenotati7: kv.get("prenotati7") ?? 0,
    noshow7: kv.get("noshow7") ?? 0,
  };
}

// Parsa il check ghl_opportunita: i numeri sono impacchettati in serie_crm come
// "aperte:6,pipeline:354,vinte7:2,valvinte7:150,perse7:1,nuove7:3".
function parseOpportunita(r: RigaLog): Opportunita | null {
  const kv = new Map<string, number>();
  for (const part of String(r.serie_crm ?? "").split(",")) {
    const [k, v] = part.split(":");
    if (k && v !== undefined) kv.set(k.trim(), Number(v));
  }
  if (kv.size === 0) return null;
  return {
    aperte: kv.get("aperte") ?? 0,
    pipeline: kv.get("pipeline") ?? 0,
    vinte: kv.get("vinte") ?? kv.get("vinte7") ?? 0,
    perse: kv.get("perse") ?? kv.get("perse7") ?? 0,
  };
}

// Parsa la serie CRM "YYYY-MM-DD:count,YYYY-MM-DD:count" in una mappa data→conteggio
function parseSerieCrm(raw?: string): Map<string, number> {
  const m = new Map<string, number>();
  if (!raw) return m;
  for (const part of String(raw).split(",")) {
    const [g, n] = part.split(":");
    if (!g) continue;
    const num = Number(n);
    if (Number.isFinite(num)) m.set(g.trim(), num);
  }
  return m;
}

// Parsa la serie acquisti "YYYY-MM-DD:n:valore,…" (valore facoltativo)
function parseSerieAcquisti(raw?: string): Map<string, { n: number; valore: number | null }> {
  const m = new Map<string, { n: number; valore: number | null }>();
  if (!raw) return m;
  for (const part of String(raw).split(",")) {
    const [g, n, v] = part.split(":");
    const num = Number(n);
    if (!g || !Number.isFinite(num)) continue;
    const val = v != null && v.trim() !== "" ? Number(v) : NaN;
    m.set(g.trim(), { n: num, valore: Number.isFinite(val) && val > 0 ? val : null });
  }
  return m;
}

// Giorno del DATO (non dell'esecuzione): il controllo delle 8:00 del giorno D
// riporta i numeri del giorno D-1. Così l'asse del grafico usa i giorni reali
// e si allinea con la serie CRM (che è già per data reale del contatto).
function giornoDato(ts: string): string {
  const d = parseTs(ts);
  if (!d) return String(ts).slice(0, 10);
  d.setDate(d.getDate() - 1);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

// Costruisce la serie giornaliera (per giorno: lead + spesa), fino a 30 giorni.
// Il selettore di periodo nella UI ne prende poi la fetta 24h/7g/30g.
function buildStorico(righe: RigaLog[]): PuntoStorico[] {
  type Slot = { lead: number | null; spesa: number | null; acq: number | null; val: number | null };
  const perGiorno = new Map<string, Slot>();
  // I giorni li danno volume_lead e spesa_giorno; gli acquisti si agganciano
  // ai giorni esistenti (la riga acquisti c'è solo per i clienti e-commerce).
  const acquistiDelGiorno = new Map<string, { acq: number | null; val: number | null }>();

  for (const r of righe) {
    const g = giornoDato(r.timestamp);
    if (r.check === "acquisti") {
      acquistiDelGiorno.set(g, { acq: parseNum(r.valore), val: parseNum(r.baseline) });
      continue;
    }
    if (r.check !== "volume_lead" && r.check !== "spesa_giorno") continue;
    if (!perGiorno.has(g)) perGiorno.set(g, { lead: null, spesa: null, acq: null, val: null });
    const slot = perGiorno.get(g)!;
    if (r.check === "volume_lead") slot.lead = parseNum(r.valore);
    if (r.check === "spesa_giorno") slot.spesa = parseNum(r.valore);
  }
  for (const [g, a] of acquistiDelGiorno) {
    const slot = perGiorno.get(g);
    if (slot) {
      slot.acq = a.acq;
      slot.val = a.val;
    }
  }

  const giorni = Array.from(perGiorno.keys()).sort(); // asc
  const ultimi30 = giorni.slice(-30);

  return ultimi30.map((g) => {
    const s = perGiorno.get(g)!;
    const p: PuntoStorico = { giorno: g, lead: s.lead ?? 0, spesa: s.spesa ?? 0 };
    if (s.acq != null) p.acquisti = s.acq;
    if (s.val != null && s.val > 0) p.valoreAcquisti = s.val;
    return p;
  });
}
