"use client";

import { consiglioPer } from "@/lib/consigliere";
import {
  COLORE_ESITO,
  LABEL_ESITO,
  checkLabel,
  formatDecimale,
  formatDurataAllarme,
  formatEuro,
  formatNumero,
  formatTimestamp,
} from "@/lib/format";
import { gsap, useGSAP } from "@/lib/gsap";
import type { CheckDerivato, ClienteDerivato, Esito, PuntoStorico } from "@/lib/types";
import { useRef, useState, type KeyboardEvent } from "react";
import { CountUp } from "./CountUp";
import { Funnel } from "./Funnel";
import { HistoryChart } from "./HistoryChart";
import { Semaforo } from "./Semaforo";

// ─────────────────────────────────────────────────────────────
// Dettaglio cliente, diviso in schede: Panoramica (numeri chiave, funnel e
// cosa sistemare), Andamento (solo il grafico), CRM (GoHighLevel) e Controlli
// (tutti i controlli della Sentinella, raggruppati). Il selettore di periodo
// vale per tutte le schede che mostrano numeri.
// ─────────────────────────────────────────────────────────────

type Periodo = "24h" | "7g" | "30g";
type Scheda = "panoramica" | "andamento" | "crm" | "controlli";

const PERIODI: { k: Periodo; label: string }[] = [
  { k: "24h", label: "Ieri" },
  { k: "7g", label: "7 giorni" },
  { k: "30g", label: "30 giorni" },
];

const GIORNI: Record<Periodo, number> = { "24h": 1, "7g": 7, "30g": 30 };
const NOME_PERIODO: Record<Periodo, string> = {
  "24h": "ieri",
  "7g": "ultimi 7 giorni",
  "30g": "ultimi 30 giorni",
};

const RANK: Record<Esito, number> = { OK: 0, WARNING: 1, CRITICO: 2 };

// Gruppi della scheda Controlli (l'ordine è quello mostrato)
const GRUPPI_CONTROLLI: { titolo: string; checks: string[] }[] = [
  {
    titolo: "Account e campagne Meta",
    checks: ["stato_account", "token", "campagne_issues", "erogazione", "spesa_giorno", "stanchezza"],
  },
  { titolo: "Risultati", checks: ["volume_lead", "zero_lead_spesa", "cpl", "acquisti"] },
  { titolo: "Tracciamento e sito", checks: ["pixel_capi", "sito", "integrazione_crm"] },
  {
    titolo: "CRM · GoHighLevel",
    checks: [
      "ghl_lead",
      "ghl_lead_fermi",
      "ghl_completezza",
      "ghl_automazioni",
      "ghl_opportunita",
      "ghl_appuntamenti",
      "ghl_contatti",
    ],
  },
  { titolo: "Automazioni n8n", checks: ["n8n_errori"] },
];
const CHECK_NOTI = new Set(GRUPPI_CONTROLLI.flatMap((g) => g.checks));
const CHECK_CRM = new Set(["integrazione_crm", ...GRUPPI_CONTROLLI[3].checks]);

function somma(dati: PuntoStorico[], campo: "lead" | "spesa" | "acquisti" | "valoreAcquisti"): number {
  return dati.reduce((s, p) => s + (p[campo] ?? 0), 0);
}

// Baseline lead (attesi/giorno) da stringa dello Sheet: "0,7" → 0.7
function parseBaseline(raw: string | null | undefined): number | null {
  if (raw == null || String(raw).trim() === "") return null;
  const n = Number(String(raw).replace(",", ".").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

// Formatta la baseline: intero senza decimali, altrimenti una cifra decimale
function fmtBaseline(n: number): string {
  return n % 1 === 0 ? formatNumero(n) : formatDecimale(n);
}

// Dettaglio del check campagne_issues senza il prefisso ridondante col titolo
// della casella: "Campagne con problemi: X (motivo)" → "X (motivo)".
function descriviProblemiCampagne(dettaglio: string): string {
  return dettaglio.replace(/^\s*Campagne con problemi:\s*/i, "").trim() || dettaglio;
}

// Un check "conta" solo se è dell'ultimo giro e non è OK
function inAllarme(c: CheckDerivato): boolean {
  return c.fresco !== false && c.esito !== "OK";
}

export function ClientDetail({ cliente }: { cliente: ClienteDerivato }) {
  const [periodo, setPeriodo] = useState<Periodo>("24h");
  const [scheda, setScheda] = useState<Scheda>("panoramica");

  const colore = COLORE_ESITO[cliente.esito];
  const storico = cliente.storico ?? [];
  const giorni = GIORNI[periodo];
  const finestra = storico.slice(-giorni);
  const vendite = cliente.risultato === "acquisti";

  const haCrm =
    cliente.leadCrm != null ||
    cliente.automazioni != null ||
    cliente.opportunita != null ||
    cliente.appuntamenti != null;

  const allarmi = cliente.checks.filter(inAllarme);
  const schede: { k: Scheda; label: string; avvisi: CheckDerivato[] }[] = [
    { k: "panoramica", label: "Panoramica", avvisi: [] },
    { k: "andamento", label: "Andamento", avvisi: [] },
    ...(haCrm
      ? [{ k: "crm" as const, label: "CRM", avvisi: allarmi.filter((c) => CHECK_CRM.has(c.check)) }]
      : []),
    { k: "controlli", label: "Controlli", avvisi: allarmi },
  ];
  // Se il cliente scelto non ha la scheda aperta (es. niente CRM), torna alla panoramica
  const attiva: Scheda = schede.some((s) => s.k === scheda) ? scheda : "panoramica";

  // Le schede entrano con una dissolvenza breve a ogni cambio
  const pannello = useRef<HTMLDivElement>(null);
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        gsap.from(pannello.current, { autoAlpha: 0, y: 6, duration: 0.3, ease: "power2.out" });
      });
      return () => mm.revert();
    },
    { dependencies: [attiva], revertOnUpdate: true }
  );

  // Frecce sinistra/destra per spostarsi fra le schede (pattern tablist)
  const onTastiera = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const i = schede.findIndex((s) => s.k === attiva);
    const j = (i + (e.key === "ArrowRight" ? 1 : -1) + schede.length) % schede.length;
    setScheda(schede[j].k);
    const bottone = e.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[j];
    bottone?.focus();
  };

  const ultimoGiro = cliente.checks.reduce<string | null>(
    (m, c) => (c.fresco !== false && (!m || c.timestamp > m) ? c.timestamp : m),
    null
  );

  return (
    <section className="bg-card border border-bordo" style={{ borderRadius: 0 }}>
      {/* Intestazione */}
      <div
        className="flex items-center gap-3 px-6 py-5 border-b border-bordo"
        style={{ borderLeft: `3px solid ${colore}` }}
      >
        <Semaforo esito={cliente.esito} size={14} />
        <div>
          <h2 className="cifra text-3xl text-inchiostro leading-none">{cliente.cliente}</h2>
          <p className="etichetta mt-1" style={{ color: colore }}>
            {LABEL_ESITO[cliente.esito]}
            {cliente.giorniAllarme != null && ` · ${formatDurataAllarme(cliente.giorniAllarme)}`}
          </p>
        </div>
        {cliente.config?.ad_account_id && (
          <p className="ml-auto text-xs text-taupe-chiaro font-mono hidden sm:block">
            {cliente.config.ad_account_id}
          </p>
        )}
      </div>

      {/* Schede + periodo (il periodo vale per tutte le schede con numeri) */}
      <div className="flex items-end justify-between gap-x-4 gap-y-2 px-3 sm:px-6 pt-3 border-b border-bordo flex-wrap">
        <div role="tablist" aria-label="Sezioni del cliente" className="flex sm:gap-1 -mb-px max-w-full overflow-x-auto [scrollbar-width:none]" onKeyDown={onTastiera}>
          {schede.map((s) => {
            const sel = s.k === attiva;
            const grave = s.avvisi.reduce<Esito>(
              (m, c) => (RANK[c.esito] > RANK[m] ? c.esito : m),
              "OK"
            );
            return (
              <button
                key={s.k}
                role="tab"
                id={`scheda-${s.k}`}
                aria-selected={sel}
                aria-controls="pannello-cliente"
                tabIndex={sel ? 0 : -1}
                onClick={() => setScheda(s.k)}
                className="etichetta !text-[0.6rem] !tracking-[0.8px] sm:!text-[0.68rem] sm:!tracking-[1.5px] px-1.5 sm:px-3 py-2.5 transizione flex items-center gap-1 sm:gap-1.5 whitespace-nowrap shrink-0"
                style={{
                  color: sel ? "#5C1A28" : "#6E6352",
                  borderBottom: `2px solid ${sel ? "#5C1A28" : "transparent"}`,
                }}
              >
                {s.label}
                {s.avvisi.length > 0 && (
                  <span
                    className="inline-flex items-center justify-center rounded-full text-[0.55rem] leading-none"
                    style={{
                      minWidth: 16,
                      height: 16,
                      padding: "0 4px",
                      backgroundColor: COLORE_ESITO[grave],
                      color: "#FDFBF6",
                    }}
                  >
                    {s.avvisi.length}
                    <span className="sr-only"> da sistemare</span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="pb-2.5">
          {attiva === "controlli" ? (
            <p className="text-[0.7rem] text-taupe-chiaro">
              Ultimo controllo: {formatTimestamp(ultimoGiro)}
            </p>
          ) : (
            <SelettorePeriodo valore={periodo} onChange={setPeriodo} />
          )}
        </div>
      </div>

      <div ref={pannello} id="pannello-cliente" role="tabpanel" aria-labelledby={`scheda-${attiva}`}>
        {attiva === "panoramica" && (
          <>
            <Numeri cliente={cliente} periodo={periodo} finestra={finestra} />
            <Funnel
              cliente={cliente}
              finestra={finestra}
              giorni={giorni}
              nomePeriodo={NOME_PERIODO[periodo]}
            />
            <DaSistemare allarmi={allarmi} onApri={() => setScheda("controlli")} />
          </>
        )}

        {attiva === "andamento" && (
          <div className="px-6 py-6">
            <p className="etichetta text-taupe mb-1">
              Andamento · {periodo === "30g" ? "ultimi 30 giorni" : "ultimi 7 giorni"}
            </p>
            <p className="text-[0.7rem] text-taupe-chiaro mb-4">
              {periodo === "24h"
                ? "Con «Ieri» il grafico mostra la settimana, per confrontare ieri con i giorni prima."
                : "Un punto per giorno. Passa il mouse sulle barre per i valori."}
            </p>
            <HistoryChart
              dati={periodo === "30g" ? storico.slice(-30) : storico.slice(-7)}
              pannelli={vendite ? ["acquisti"] : cliente.haAcquisti ? ["lead", "acquisti"] : ["lead"]}
            />
          </div>
        )}

        {attiva === "crm" && <SchedaCrm cliente={cliente} periodo={periodo} finestra={finestra} />}

        {attiva === "controlli" && <SchedaControlli checks={cliente.checks} />}
      </div>
    </section>
  );
}

// ── Panoramica ────────────────────────────────────────────────

function Numeri({
  cliente,
  periodo,
  finestra,
}: {
  cliente: ClienteDerivato;
  periodo: Periodo;
  finestra: PuntoStorico[];
}) {
  const tetto = cliente.config?.spesa_max_giorno ?? null;
  const vendite = cliente.risultato === "acquisti";
  const ieri = periodo === "24h";

  const spesa = ieri ? cliente.spesaIeri : somma(finestra, "spesa");
  const lead = ieri ? cliente.leadIeri : somma(finestra, "lead");
  const cpl = ieri ? cliente.cpl : lead != null && lead > 0 && spesa != null ? spesa / lead : null;
  const acquisti = ieri ? cliente.acquistiIeri : somma(finestra, "acquisti");
  const valoreAcq = ieri ? cliente.valoreAcquistiIeri : somma(finestra, "valoreAcquisti") || null;
  const cpa = spesa != null && acquisti != null && acquisti > 0 ? spesa / acquisti : null;
  const roas = spesa != null && spesa > 0 && valoreAcq != null ? valoreAcq / spesa : null;
  const spesaOltre = ieri && tetto != null && spesa != null && spesa > tetto;

  const suffisso = ieri ? "ieri" : periodo === "7g" ? "7 giorni" : "30 giorni";
  // Giorni davvero presenti nello storico (un cliente nuovo ne ha meno di 30)
  const giorni = ieri ? 1 : Math.max(finestra.length, 1);
  const parziale = !ieri && finestra.length < GIORNI[periodo];
  const totale = parziale ? `Totale dei ${finestra.length} giorni disponibili` : "Totale del periodo";

  // Baseline lead scalata sul periodo: la Sentinella scrive gli attesi/giorno
  const baseline = parseBaseline(cliente.checks.find((c) => c.check === "volume_lead")?.baseline);
  const baselinePeriodo = baseline != null ? Math.round(baseline * giorni * 10) / 10 : null;
  const baselineLabel =
    baselinePeriodo == null
      ? "Attesi: non disponibile"
      : ieri
        ? `Attesi ${fmtBaseline(baselinePeriodo)}`
        : `Attesi ~${fmtBaseline(baselinePeriodo)}${parziale ? ` in ${finestra.length} giorni` : ""}`;

  const campagneRiga = cliente.checks.find((c) => c.check === "campagne_issues");
  const campagneInAllarme = campagneRiga != null && campagneRiga.esito !== "OK";

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-px bg-bordo">
      <MetricCard
        label={`Spesa ${suffisso}`}
        valore={formatEuro(spesa)}
        n={spesa}
        format={formatEuro}
        sotto={ieri ? (tetto != null ? `Tetto ${formatEuro(tetto)} al giorno` : "Nessun tetto impostato") : totale}
        allarme={spesaOltre}
      />
      {vendite ? (
        <>
          <MetricCard
            label={`Acquisti ${suffisso}`}
            valore={formatNumero(acquisti)}
            n={acquisti}
            format={formatNumero}
            sotto={valoreAcq != null ? `Valore ${formatEuro(valoreAcq)}` : "Acquisti sul sito (Pixel Meta)"}
          />
          <MetricCard
            label={`Costo per acquisto ${suffisso}`}
            valore={cpa != null ? formatEuro(cpa) : "n/d"}
            n={cpa}
            format={formatEuro}
            sotto={cpa == null ? "Nessun acquisto nel periodo" : roas != null ? `ROAS ${formatDecimale(roas)}` : "Spesa ÷ acquisti"}
            na={cpa == null}
          />
        </>
      ) : (
        <>
          <MetricCard
            label={`Lead Meta ${suffisso}`}
            valore={formatNumero(lead)}
            n={lead}
            format={formatNumero}
            sotto={baselineLabel}
          />
          <MetricCard
            label={`CPL ${suffisso}`}
            valore={cpl != null ? formatEuro(cpl) : "n/d"}
            n={cpl}
            format={formatEuro}
            sotto={cpl != null ? "Spesa ÷ lead" : "Nessun lead nel periodo"}
            na={cpl == null}
          />
        </>
      )}
      <MetricCard
        label="Campagne con problemi"
        valore={cliente.campagneProblemi != null ? formatNumero(cliente.campagneProblemi) : "non monitorato"}
        n={cliente.campagneProblemi}
        format={formatNumero}
        sotto={
          cliente.campagneProblemi == null
            ? "In attesa dalla Sentinella"
            : campagneInAllarme
              ? descriviProblemiCampagne(campagneRiga!.dettaglio)
              : "Situazione di oggi"
        }
        allarme={campagneInAllarme || (cliente.campagneProblemi ?? 0) > 0}
        na={cliente.campagneProblemi == null}
      />
    </div>
  );
}

// Elenco corto di cosa non va, dal più grave: il dettaglio completo è in Controlli
function DaSistemare({ allarmi, onApri }: { allarmi: CheckDerivato[]; onApri: () => void }) {
  // Dal più grave; a parità, prima le cause (account, integrazione) dei sintomi
  const CAUSE = ["stato_account", "token", "integrazione_crm", "sito", "pixel_capi"];
  const prio = (c: CheckDerivato) => (CAUSE.includes(c.check) ? 0 : 1);
  const ordinati = [...allarmi].sort(
    (a, b) => RANK[b.esito] - RANK[a.esito] || prio(a) - prio(b)
  );
  if (ordinati.length === 0) {
    return (
      <div className="px-6 py-4 border-t border-bordo">
        <p className="text-[0.75rem]" style={{ color: "#4A6B4F" }}>
          Tutti i controlli dell&apos;ultimo giro sono in ordine.
        </p>
      </div>
    );
  }
  const MAX = 4;
  return (
    <div className="px-6 py-4 border-t border-bordo">
      <p className="etichetta text-taupe mb-3">Da sistemare</p>
      <ul className="space-y-2">
        {ordinati.slice(0, MAX).map((c) => (
          <li key={c.check} className="flex items-start gap-2.5">
            <Pallino esito={c.esito} />
            <p className="text-[0.75rem] leading-relaxed text-inchiostro line-clamp-2" title={c.dettaglio}>
              <strong className="font-medium">{checkLabel(c.check)}</strong>
              <span className="sr-only"> ({LABEL_ESITO[c.esito]})</span>
              <span className="text-taupe"> · {c.dettaglio}</span>
            </p>
          </li>
        ))}
      </ul>
      <button onClick={onApri} className="etichetta text-bordeaux mt-3 hover:underline">
        {ordinati.length > MAX ? `Vedi tutti i ${ordinati.length} controlli →` : "Vedi cosa fare →"}
      </button>
    </div>
  );
}

// ── CRM ───────────────────────────────────────────────────────

function SchedaCrm({
  cliente,
  periodo,
  finestra,
}: {
  cliente: ClienteDerivato;
  periodo: Periodo;
  finestra: PuntoStorico[];
}) {
  const vendite = cliente.risultato === "acquisti";
  const fermi = cliente.checks.find((c) => c.check === "ghl_lead_fermi");
  const completezza = cliente.checks.find((c) => c.check === "ghl_completezza");
  const integrazione = cliente.checks.find((c) => c.check === "integrazione_crm");
  return (
    <>
      {cliente.leadCrm != null && !vendite && (
        <LeadCrm cliente={cliente} periodo={periodo} finestra={finestra} />
      )}

      {/* Situazione attuale: non dipende dal periodo */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-px bg-bordo border-t border-bordo">
        {cliente.opportunita && (
          <Riquadro titolo="Trattative aperte" nota="Situazione di oggi">
            <p className="cifra text-3xl leading-none text-bordeaux">
              {formatNumero(cliente.opportunita.aperte)}
            </p>
            <p className="text-[0.72rem] text-taupe mt-2 leading-relaxed">
              {formatEuro(cliente.opportunita.pipeline)} in pipeline ·{" "}
              <span className="text-ok">{formatNumero(cliente.opportunita.vinte)} vinte</span> ·{" "}
              {formatNumero(cliente.opportunita.perse)} perse
            </p>
          </Riquadro>
        )}
        {cliente.appuntamenti && (
          <Riquadro titolo="Appuntamenti" nota="Prossimi in agenda">
            <p className="cifra text-3xl leading-none text-bordeaux">
              {formatNumero(cliente.appuntamenti.prossimi)}
            </p>
            <p className="text-[0.72rem] text-taupe mt-2 leading-relaxed">
              {formatNumero(cliente.appuntamenti.prenotati7)} prenotati negli ultimi 7 giorni
              {cliente.appuntamenti.noshow7 > 0 && (
                <span style={{ color: "#B67B2E" }}> · {formatNumero(cliente.appuntamenti.noshow7)} no-show</span>
              )}
            </p>
          </Riquadro>
        )}
        {cliente.automazioni && (
          <Riquadro titolo="Automazioni GHL" nota="Situazione di oggi">
            <p className="cifra text-3xl leading-none text-bordeaux">
              {formatNumero(cliente.automazioni.attivi)}
              <span className="text-sm text-taupe font-normal"> attive</span>
            </p>
            <p
              className="text-[0.72rem] mt-2 leading-relaxed line-clamp-3"
              style={{ color: cliente.automazioni.bozze > 0 ? "#B67B2E" : "#6E6352" }}
              title={cliente.automazioni.nomiBozze ?? undefined}
            >
              {cliente.automazioni.bozze > 0
                ? `${formatNumero(cliente.automazioni.bozze)} in bozza${
                    cliente.automazioni.nomiBozze ? `: ${cliente.automazioni.nomiBozze}` : ""
                  }`
                : "Nessuna in bozza"}
            </p>
          </Riquadro>
        )}
      </div>

      {[integrazione, fermi, completezza].some((c) => c) && (
        <div className="px-6 py-4 border-t border-bordo">
          <p className="etichetta text-taupe mb-3">Controlli sul CRM</p>
          <ul className="space-y-3">
            {[integrazione, fermi, completezza]
              .filter((c): c is CheckDerivato => c != null)
              .map((c) => (
                <RigaControllo key={c.check} c={c} />
              ))}
          </ul>
        </div>
      )}
    </>
  );
}

// Lead reali dal CRM nel periodo, confrontati con quelli che vede Meta
function LeadCrm({
  cliente,
  periodo,
  finestra,
}: {
  cliente: ClienteDerivato;
  periodo: Periodo;
  finestra: PuntoStorico[];
}) {
  const e = cliente.leadCrmEsito;
  const allarme = e === "CRITICO" || e === "WARNING";
  const colore = allarme ? COLORE_ESITO[e!] : "#5C1A28";
  const conCrm = finestra.filter((p) => p.leadCrm != null);
  const lead =
    conCrm.length > 0
      ? conCrm.reduce((s, p) => s + (p.leadCrm ?? 0), 0)
      : periodo === "7g"
        ? cliente.leadCrm ?? 0
        : null;
  const metaLead = somma(finestra, "lead");
  const parziale = conCrm.length > 0 && conCrm.length < finestra.length;
  return (
    <div className="px-6 py-5">
      <p className="etichetta text-taupe mb-3">Lead reali · {NOME_PERIODO[periodo]}</p>
      <div className="flex items-end gap-3 flex-wrap">
        <p className="cifra text-4xl leading-none" style={{ color: colore }}>
          {lead != null ? formatNumero(lead) : "n/d"}
        </p>
        <p className="text-[0.72rem] text-taupe mb-1">
          nel CRM · Meta ne ha registrati <strong className="text-inchiostro">{formatNumero(metaLead)}</strong>
          {parziale && ` · CRM disponibile su ${conCrm.length} giorni`}
        </p>
      </div>
      {allarme && cliente.checks.find((c) => c.check === "ghl_lead")?.dettaglio && (
        <p className="text-[0.72rem] mt-2" style={{ color: colore }}>
          {cliente.checks.find((c) => c.check === "ghl_lead")!.dettaglio}
        </p>
      )}
    </div>
  );
}

function Riquadro({
  titolo,
  nota,
  children,
}: {
  titolo: string;
  nota: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-panel px-5 py-4">
      <p className="etichetta text-taupe">{titolo}</p>
      <p className="text-[0.62rem] text-taupe-chiaro mb-2">{nota}</p>
      {children}
    </div>
  );
}

// ── Controlli ─────────────────────────────────────────────────

function SchedaControlli({ checks }: { checks: CheckDerivato[] }) {
  const gruppi = [
    ...GRUPPI_CONTROLLI.map((g) => ({
      titolo: g.titolo,
      righe: g.checks
        .map((k) => checks.find((c) => c.check === k))
        .filter((c): c is CheckDerivato => c != null),
    })),
    { titolo: "Altro", righe: checks.filter((c) => !CHECK_NOTI.has(c.check)) },
  ].filter((g) => g.righe.length > 0);

  return (
    <div className="divide-y divide-bordo">
      {gruppi.map((g) => {
        // In ogni gruppo prima ciò che è in allarme
        const peso = (c: CheckDerivato) => (inAllarme(c) ? RANK[c.esito] : 0);
        const righe = [...g.righe].sort((a, b) => peso(b) - peso(a));
        return (
          <div key={g.titolo} className="px-6 py-4">
            <p className="etichetta text-taupe mb-3">{g.titolo}</p>
            <ul className="space-y-3">
              {righe.map((c) => (
                <RigaControllo key={c.check} c={c} />
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

function RigaControllo({ c }: { c: CheckDerivato }) {
  const vecchio = c.fresco === false;
  const allarme = inAllarme(c);
  return (
    <li className="flex items-start gap-2.5">
      <Pallino esito={vecchio ? null : c.esito} />
      <div className="min-w-0">
        <p className="text-[0.78rem] text-inchiostro leading-snug">
          <strong className="font-medium">{checkLabel(c.check)}</strong>
          <span className="text-[0.68rem] ml-1.5" style={{ color: vecchio ? "#A79C8A" : COLORE_ESITO[c.esito] }}>
            {vecchio ? "dato non aggiornato" : LABEL_ESITO[c.esito]}
          </span>
        </p>
        <p className="text-[0.72rem] text-taupe leading-relaxed mt-0.5">{c.dettaglio}</p>
        {allarme && (
          <p className="text-[0.72rem] text-inchiostro leading-relaxed mt-1 pl-2.5" style={{ borderLeft: `2px solid ${COLORE_ESITO[c.esito]}` }}>
            {c.azione_consigliata || consiglioPer(c.check, c.esito)}
          </p>
        )}
      </div>
    </li>
  );
}

function Pallino({ esito }: { esito: Esito | null }) {
  return (
    <span
      aria-hidden
      className="mt-[0.35rem] shrink-0 rounded-full"
      style={{ width: 8, height: 8, backgroundColor: esito ? COLORE_ESITO[esito] : "#CFC6B5" }}
    />
  );
}

// ── Elementi comuni ───────────────────────────────────────────

function SelettorePeriodo({
  valore,
  onChange,
}: {
  valore: Periodo;
  onChange: (p: Periodo) => void;
}) {
  return (
    <div className="inline-flex border border-bordo" style={{ borderRadius: 2 }} role="group" aria-label="Periodo">
      {PERIODI.map((p, i) => {
        const attivo = p.k === valore;
        return (
          <button
            key={p.k}
            onClick={() => onChange(p.k)}
            aria-pressed={attivo}
            className="etichetta px-3 py-1.5 transizione"
            style={{
              backgroundColor: attivo ? "#5C1A28" : "transparent",
              color: attivo ? "#FDFBF6" : "#6E6352",
              borderLeft: i > 0 ? "1px solid #DDD5C4" : "none",
            }}
          >
            {p.label}
          </button>
        );
      })}
    </div>
  );
}

function MetricCard({
  label,
  valore,
  sotto,
  allarme = false,
  na = false,
  n,
  format,
}: {
  label: string;
  valore: string;
  sotto: string;
  allarme?: boolean;
  na?: boolean;
  // Se passati (e il dato è disponibile), il numero sale da 0 al valore
  n?: number | null;
  format?: (x: number) => string;
}) {
  return (
    <div className="bg-panel px-5 py-5">
      <p className="etichetta text-taupe mb-2">{label}</p>
      {na ? (
        // Dato non disponibile: reso in stile attenuato, non come numero grande
        <p className="mb-1.5 text-lg text-taupe-chiaro italic leading-none py-2">{valore}</p>
      ) : (
        <p className="cifra text-4xl mb-1.5" style={{ color: allarme ? "#8E2A3C" : "#5C1A28" }}>
          {n != null && format != null ? <CountUp value={n} format={format} /> : valore}
        </p>
      )}
      <p
        className="text-[0.72rem] text-taupe line-clamp-2"
        style={{ color: allarme && !na ? "#8E2A3C" : undefined }}
        title={sotto}
      >
        {sotto}
      </p>
    </div>
  );
}
