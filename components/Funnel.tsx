"use client";

import { formatEuro, formatNumero } from "@/lib/format";
import { gsap, useGSAP } from "@/lib/gsap";
import type { ClienteDerivato, PuntoStorico } from "@/lib/types";
import { useRef } from "react";

// ─────────────────────────────────────────────────────────────
// Funnel end-to-end sul periodo scelto: Spesa → Lead → Appuntamenti.
// Mostra i tassi di conversione fra gli stadi ed evidenzia DOVE si rompe
// la catena, con la causa probabile. È la vista diagnostica: invece di
// leggere 10 semafori, vedi subito in quale punto il cliente perde valore.
// Segue il selettore di periodo; gli appuntamenti esistono solo sui 7 giorni.
// ─────────────────────────────────────────────────────────────

const BORDEAUX = "#5C1A28";
const WARNING = "#B67B2E";
const CRITICO = "#8E2A3C";
const OK = "#4A6B4F";

function somma(dati: PuntoStorico[], campo: "lead" | "spesa" | "acquisti" | "valoreAcquisti"): number {
  return dati.reduce((s, p) => s + (p[campo] ?? 0), 0);
}

// Soglie: sotto il 10% lead→appuntamento è un collo di bottiglia da guardare.
const SOGLIA_APPUNT = 0.1;
// Meta che traccia oltre il 20% in più del CRM = possibile perdita in ingresso.
const SOGLIA_TRACCIAMENTO = 1.2;

interface Rottura {
  dove: "spesa-lead" | "lead-appunt" | "spesa-acquisti";
  causa: string;
  gravita: "WARNING" | "CRITICO";
}

export function Funnel({
  cliente,
  finestra,
  giorni,
  nomePeriodo,
}: {
  cliente: ClienteDerivato;
  finestra: PuntoStorico[]; // giorni del periodo scelto (1, 7 o 30)
  giorni: number;
  nomePeriodo: string; // "ieri", "ultimi 7 giorni", "ultimi 30 giorni"
}) {
  // Nodi e frecce entrano in sequenza, a ogni cambio di cliente
  const radice = useRef<HTMLDivElement>(null);
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const tl = gsap.timeline({ defaults: { ease: "power2.out" } });
        tl.from(".cdc-nodo", { autoAlpha: 0, y: 10, duration: 0.45, stagger: 0.12 });
        tl.from(".cdc-freccia", { autoAlpha: 0, x: -6, duration: 0.35, stagger: 0.12 }, 0.2);
        tl.from(".cdc-rottura", { autoAlpha: 0, y: 6, duration: 0.4 }, "-=0.1");
      });
      return () => mm.revert();
    },
    { scope: radice, dependencies: [cliente.cliente, giorni], revertOnUpdate: true }
  );

  const suff = giorni === 1 ? "ieri" : `${giorni}g`;
  const spesa7 = somma(finestra, "spesa");
  if (cliente.risultato === "acquisti")
    return <FunnelVendite radice={radice} storico7={finestra} spesa7={spesa7} suff={suff} nomePeriodo={nomePeriodo} />;
  const metaLead7 = somma(finestra, "lead");
  // Lead CRM del periodo: dalla serie giornaliera; se manca, il totale 7 giorni
  const conCrm = finestra.filter((p) => p.leadCrm != null);
  const crmLead7 =
    conCrm.length > 0
      ? conCrm.reduce((s, p) => s + (p.leadCrm ?? 0), 0)
      : giorni === 7
        ? cliente.leadCrm
        : null;
  const usaCrm = crmLead7 != null;
  const lead7 = usaCrm ? crmLead7! : metaLead7;
  // Gli appuntamenti la Sentinella li conta solo sugli ultimi 7 giorni
  const appunt7 = giorni === 7 ? cliente.appuntamenti?.prenotati7 ?? null : null;

  // Serve almeno spesa o lead per avere senso
  if (spesa7 <= 0 && lead7 <= 0) return null;

  const cpl = lead7 > 0 ? spesa7 / lead7 : null;
  const convAppunt = appunt7 != null && lead7 > 0 ? appunt7 / lead7 : null;

  // Dove si rompe la catena? (dalla più grave)
  let rottura: Rottura | null = null;
  if (spesa7 > 0 && lead7 === 0 && giorni === 1) {
    // Un giorno solo senza lead può essere normale: segnale, non allarme
    rottura = {
      dove: "spesa-lead",
      gravita: "WARNING",
      causa: "Ieri spesa senza lead: se si ripete, passa a 7 giorni per capire se è un problema vero.",
    };
  } else if (spesa7 > 0 && lead7 === 0) {
    rottura = {
      dove: "spesa-lead",
      gravita: "CRITICO",
      causa:
        usaCrm && metaLead7 > 0
          ? `Meta registra ${formatNumero(metaLead7)} lead ma nel CRM non ne arriva nessuno: il collegamento modulo → GHL è interrotto.`
          : "Spesa senza lead: controlla tracciamento (Pixel/CAPI) e form, o l'erogazione delle campagne.",
    };
  } else if (convAppunt != null && convAppunt < SOGLIA_APPUNT && appunt7 === 0) {
    rottura = {
      dove: "lead-appunt",
      gravita: "CRITICO",
      causa:
        "Lead che non diventano appuntamenti: velocità di risposta, nurturing o qualità dei lead.",
    };
  } else if (convAppunt != null && convAppunt < SOGLIA_APPUNT) {
    rottura = {
      dove: "lead-appunt",
      gravita: "WARNING",
      causa: "Pochi appuntamenti sui lead: rivedi follow-up, nurturing e offerta.",
    };
  }

  // Nota tracciamento: Meta vede molti più lead di quelli arrivati nel CRM
  const perditaTracciamento =
    usaCrm && crmLead7! > 0 && metaLead7 > crmLead7! * SOGLIA_TRACCIAMENTO;

  const nodi: NodoProps[] = [
    { label: `Spesa ${suff}`, valore: formatEuro(spesa7), tenue: true },
    {
      label: usaCrm ? "Lead reali · CRM" : "Lead · Meta",
      valore: formatNumero(lead7),
      sub: usaCrm ? `Meta: ${formatNumero(metaLead7)}` : undefined,
    },
  ];
  if (appunt7 != null) {
    nodi.push({ label: "Appuntamenti 7g", valore: formatNumero(appunt7) });
  }
  const crmParziale = usaCrm && conCrm.length > 0 && conCrm.length < finestra.length;
  if (crmParziale) {
    nodi[1].sub = `Meta: ${formatNumero(metaLead7)} · CRM su ${conCrm.length} giorni`;
  }

  // Metriche sulle frecce (fra i nodi)
  const frecce: FrecciaProps[] = [
    {
      etichetta: cpl != null ? `CPL ${formatEuro(cpl)}` : "—",
      evidenzia: rottura?.dove === "spesa-lead" ? rottura.gravita : null,
    },
  ];
  if (appunt7 != null) {
    frecce.push({
      etichetta: convAppunt != null ? `${Math.round(convAppunt * 100)}%` : "—",
      evidenzia: rottura?.dove === "lead-appunt" ? rottura.gravita : null,
    });
  }

  return (
    <div ref={radice} className="px-6 py-5 border-t border-bordo">
      <div className="flex items-baseline justify-between gap-3 flex-wrap mb-4">
        <p className="etichetta text-taupe">Funnel · {nomePeriodo}</p>
        {!rottura && (
          <span className="etichetta text-[0.6rem]" style={{ color: OK }}>
            Catena in salute
          </span>
        )}
      </div>

      {/* Catena: nodi + frecce. Colonna su mobile, riga su desktop. */}
      <div className="flex flex-col sm:flex-row sm:items-stretch gap-2">
        {nodi.map((n, i) => (
          <div key={n.label} className="contents">
            <Nodo {...n} />
            {i < frecce.length && <Freccia {...frecce[i]} />}
          </div>
        ))}
      </div>

      {perditaTracciamento && (
        <p className="text-[0.72rem] mt-3 leading-relaxed" style={{ color: WARNING }}>
          Meta traccia {formatNumero(metaLead7)} lead ma nel CRM ne risultano{" "}
          {formatNumero(crmLead7!)}: possibile perdita in ingresso (form o integrazione GHL).
        </p>
      )}

      {rottura && (
        <div
          className="cdc-rottura mt-3 pl-3 py-2"
          style={{ borderLeft: `2px solid ${rottura.gravita === "CRITICO" ? CRITICO : WARNING}` }}
        >
          <p
            className="etichetta mb-1"
            style={{ color: rottura.gravita === "CRITICO" ? CRITICO : WARNING }}
          >
            Dove si rompe · {rottura.dove === "spesa-lead" ? "Spesa → Lead" : "Lead → Appuntamenti"}
          </p>
          <p className="text-[0.72rem] text-inchiostro leading-relaxed">{rottura.causa}</p>
        </div>
      )}
    </div>
  );
}

// Variante e-commerce: Spesa → Acquisti (dal Pixel), con costo per acquisto e
// ROAS quando Meta riporta il valore degli acquisti.
function FunnelVendite({
  radice,
  storico7,
  spesa7,
  suff,
  nomePeriodo,
}: {
  radice: React.RefObject<HTMLDivElement>;
  storico7: PuntoStorico[];
  spesa7: number;
  suff: string;
  nomePeriodo: string;
}) {
  const acq7 = somma(storico7, "acquisti");
  const valore7 = somma(storico7, "valoreAcquisti");
  if (spesa7 <= 0 && acq7 <= 0) return null;
  const cpa = acq7 > 0 ? spesa7 / acq7 : null;
  const roas = valore7 > 0 && spesa7 > 0 ? valore7 / spesa7 : null;
  // Su un giorno solo zero acquisti è normale: si giudica da 7 giorni in su
  const rottura: Rottura | null =
    suff !== "ieri" && spesa7 > 0 && acq7 === 0
      ? {
          dove: "spesa-acquisti",
          gravita: "CRITICO",
          causa:
            "Spesa senza acquisti: controlla il Pixel (evento Purchase), il checkout e l'erogazione delle campagne.",
        }
      : null;

  return (
    <div ref={radice} className="px-6 py-5 border-t border-bordo">
      <div className="flex items-baseline justify-between gap-3 flex-wrap mb-4">
        <p className="etichetta text-taupe">Funnel · {nomePeriodo}</p>
        {!rottura && (
          <span className="etichetta text-[0.6rem]" style={{ color: OK }}>
            Catena in salute
          </span>
        )}
      </div>
      <div className="flex flex-col sm:flex-row sm:items-stretch gap-2">
        <Nodo label={`Spesa ${suff}`} valore={formatEuro(spesa7)} tenue />
        <Freccia
          etichetta={cpa != null ? `Costo/acq. ${formatEuro(cpa)}` : "—"}
          evidenzia={rottura ? rottura.gravita : null}
        />
        <Nodo
          label="Acquisti · Meta"
          valore={formatNumero(acq7)}
          sub={
            valore7 > 0
              ? `${formatEuro(valore7)}${roas != null ? ` · ROAS ${roas.toFixed(1).replace(".", ",")}` : ""}`
              : undefined
          }
        />
      </div>
      {rottura && (
        <div className="cdc-rottura mt-3 pl-3 py-2" style={{ borderLeft: `2px solid ${CRITICO}` }}>
          <p className="etichetta mb-1" style={{ color: CRITICO }}>
            Dove si rompe · Spesa → Acquisti
          </p>
          <p className="text-[0.72rem] text-inchiostro leading-relaxed">{rottura.causa}</p>
        </div>
      )}
    </div>
  );
}

interface NodoProps {
  label: string;
  valore: string;
  sub?: string;
  tenue?: boolean;
}

function Nodo({ label, valore, sub, tenue }: NodoProps) {
  return (
    <div
      className="cdc-nodo flex-1 min-w-0 bg-panel px-4 py-3 text-center"
      style={{ borderTop: `2px solid ${tenue ? "#DDD5C4" : BORDEAUX}` }}
    >
      <p className="etichetta text-taupe mb-1 text-[0.6rem]">{label}</p>
      <p className="cifra text-2xl" style={{ color: tenue ? "#8A6A52" : BORDEAUX }}>
        {valore}
      </p>
      {sub && <p className="text-[0.62rem] text-taupe-chiaro mt-0.5">{sub}</p>}
    </div>
  );
}

interface FrecciaProps {
  etichetta: string;
  evidenzia: "WARNING" | "CRITICO" | null;
}

function Freccia({ etichetta, evidenzia }: FrecciaProps) {
  const colore = evidenzia === "CRITICO" ? CRITICO : evidenzia === "WARNING" ? WARNING : "#8A7E6D";
  return (
    <div className="cdc-freccia flex sm:flex-col items-center justify-center gap-1 px-1 shrink-0">
      {/* Freccia: giù su mobile, destra su desktop */}
      <svg
        className="rotate-90 sm:rotate-0"
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke={colore}
        strokeWidth="2"
        aria-hidden
      >
        <path d="M5 12h14M13 6l6 6-6 6" />
      </svg>
      <span
        className="etichetta text-[0.58rem] whitespace-nowrap"
        style={{ color: colore, fontWeight: evidenzia ? 600 : 500 }}
      >
        {etichetta}
      </span>
    </div>
  );
}
