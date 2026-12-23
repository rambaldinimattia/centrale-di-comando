"use client";

import { formatEuro, formatGiornoBreve, formatNumero } from "@/lib/format";
import { gsap, useGSAP } from "@/lib/gsap";
import type { PuntoStorico } from "@/lib/types";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

// useLayoutEffect nel browser, useEffect sul server (dove il primo non esiste)
const useLayoutEffectIso = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// ─────────────────────────────────────────────────────────────
// Andamento giornaliero in pannelli allineati sullo stesso asse dei giorni:
// risultati a barre sopra (lead, acquisti o entrambi), spesa (linea) sotto,
// ognuno con la propria scala. Niente doppio asse sullo stesso grafico: l'allineamento di due scale
// diverse è arbitrario e suggerisce correlazioni che non ci sono.
// Interattivo: passando sopra (o col tab) a un giorno compare la scheda con
// tutti i valori di quel giorno. Animazioni sobrie, disattivate con
// "riduci movimento"; senza JS il grafico resta completo e leggibile.
// ─────────────────────────────────────────────────────────────

const BORDEAUX = "#5C1A28";
const BORDEAUX_CHIARO = "#7B2C3D"; // cima della barra: leggera profondità
const TAUPE = "#6E6352"; // serie spesa
const INCHIOSTRO = "#2C2420";
const TESTO_TENUE = "#8C7F69";
const GRIGLIA = "#ECE5D7";
const SUPERFICIE = "#FDFBF6";
const VERDE = "#4A6B4F"; // acquisti, quando affiancano i lead
const VERDE_CHIARO = "#5E8463";

// Geometria (unità del viewBox). La larghezza è quella reale del contenitore
// (misurata), così i testi restano alla loro dimensione anche su mobile e si
// stringono solo le colonne dei giorni; le altezze sono fisse.
const W_INIZIALE = 720;
const PAD_L = 40; // etichette della scala
const PAD_R = 58; // etichetta del valore finale della spesa
const TOP_BARRE = 30; // cima del primo pannello a barre
const H_BARRE_SOLO = 150; // altezza con un solo pannello a barre
const H_BARRE_DOPPIO = 110; // altezza di ciascuno quando sono due
const STACCO = 50; // spazio fra un pannello e il successivo (titolo compreso)
const H_SPESA = 86;

export type TipoPannello = "lead" | "acquisti";

// Massimo "pulito" della scala: 1, 2, 5, 10, 20… (con 2,5 per gli importi)
function scalaPulita(max: number, interi: boolean): number {
  const v = Math.max(1, max * 1.12); // un po' d'aria sopra il valore più alto
  const pot = Math.pow(10, Math.floor(Math.log10(v)));
  const passi = interi ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  for (const p of passi) if (p * pot >= v) return p * pot;
  return 10 * pot;
}

// Barra con la cima arrotondata (4px) e la base squadrata, ancorata alla base
function pathBarra(x: number, y: number, w: number, base: number): string {
  const h = base - y;
  if (h <= 0) return "";
  const r = Math.min(4, h, w / 2);
  return `M${x},${base} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${base} Z`;
}

export function HistoryChart({
  dati,
  pannelli = ["lead"],
}: {
  dati: PuntoStorico[];
  // Pannelli a barre da mostrare, dall'alto: lead (default), acquisti o entrambi
  pannelli?: TipoPannello[];
}) {
  const radice = useRef<HTMLDivElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const idGradiente = `barra-${useId().replace(/:/g, "")}`;
  const [attivo, setAttivo] = useState<number | null>(null);
  const [tabella, setTabella] = useState(false);
  const [W, setW] = useState(W_INIZIALE);
  const [misurato, setMisurato] = useState(false);

  // Misura prima del paint, così la prima animazione parte già alla
  // larghezza vera (altrimenti la linea si "disegnerebbe" sulla geometria
  // iniziale). Poi segue i ridimensionamenti senza rianimare.
  // Dipende da `vuoto`: con un cliente senza storico il contenitore sparisce
  // e, tornando a uno con storico, ne nasce uno nuovo da osservare. Senza
  // questa dipendenza si continuava a misurare quello vecchio (staccato,
  // largo 0) e il grafico restava bloccato a 300 e ingrandito.
  const vuoto = !dati || dati.length === 0;
  useLayoutEffectIso(() => {
    const el = area.current;
    if (!el) return;
    const misura = () => {
      const w = Math.round(el.clientWidth);
      if (w > 0) setW(Math.max(300, w)); // 0 = nascosto o staccato: ignora
    };
    misura();
    setMisurato(true);
    const ro = new ResizeObserver(misura);
    ro.observe(el);
    return () => ro.disconnect();
  }, [vuoto]);

  // Se il cliente ha il monitoraggio CRM, la barra mostra i lead REALI del CRM;
  // altrimenti i lead tracciati da Meta (unico dato disponibile).
  const hasCrm = (dati ?? []).some((d) => d.leadCrm != null);
  const leadVal = (d: PuntoStorico) => (hasCrm ? d.leadCrm ?? 0 : d.lead);

  // Chiave dei dati: le animazioni ripartono quando cambiano periodo o cliente
  const acqVal = (d: PuntoStorico) => d.acquisti ?? 0;
  const chiave =
    pannelli.join(",") +
    "|" +
    (dati ?? []).map((d) => `${d.giorno}:${leadVal(d)}:${acqVal(d)}:${d.spesa}`).join("|");

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add("(prefers-reduced-motion: no-preference)", () => {
        const tl = gsap.timeline({ defaults: { ease: "power3.out" } });
        tl.from(".cdc-barra", { scaleY: 0, transformOrigin: "50% 100%", duration: 0.7, stagger: 0.025 });
        const linea = radice.current?.querySelector<SVGPathElement>(".cdc-linea");
        if (linea) {
          const lung = linea.getTotalLength();
          tl.fromTo(
            linea,
            { strokeDasharray: lung, strokeDashoffset: lung },
            { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut", clearProps: "strokeDasharray,strokeDashoffset" },
            0.15
          );
        }
        tl.from(".cdc-area", { autoAlpha: 0, duration: 0.6 }, 0.5);
        tl.from(".cdc-etichetta", { autoAlpha: 0, y: 4, duration: 0.4, stagger: 0.05 }, 0.55);
      });
      return () => mm.revert();
    },
    { scope: radice, dependencies: [chiave, misurato], revertOnUpdate: true }
  );

  if (vuoto) {
    return (
      <p className="text-sm text-taupe italic">Storico non ancora disponibile per questo cliente.</p>
    );
  }

  const n = dati.length;
  const innerW = W - PAD_L - PAD_R;
  const slot = innerW / n;
  const barW = Math.min(24, slot * 0.6);
  const xCentro = (i: number) => PAD_L + slot * i + slot / 2;

  // Pannelli a barre impilati, poi la spesa: la geometria segue quanti sono
  const hBarre = pannelli.length > 1 ? H_BARRE_DOPPIO : H_BARRE_SOLO;
  const barre = pannelli.map((tipo, k) => {
    const top = TOP_BARRE + k * (hBarre + STACCO);
    const base = top + hBarre;
    const val = tipo === "acquisti" ? acqVal : leadVal;
    const max = scalaPulita(Math.max(0, ...dati.map(val)), true);
    const y = (v: number) => base - (v / max) * hBarre;
    // Etichette dirette selettive: solo il picco e l'ultimo giorno
    const iMax = dati.reduce((m, d, i) => (val(d) > val(dati[m]) ? i : m), 0);
    const etichette = new Set([iMax, n - 1].filter((i) => val(dati[i]) > 0));
    // Righe della scala: 0, metà, massimo (la metà solo se è un numero intero)
    const righe = [0, max / 2, max].filter((v) => Number.isInteger(v));
    // Il primo pannello è bordeaux; gli acquisti accanto ai lead sono verdi
    const verde = tipo === "acquisti" && k > 0;
    const titolo =
      tipo === "acquisti"
        ? "Acquisti (Pixel Meta) · al giorno"
        : hasCrm
          ? "Lead reali (CRM) · al giorno"
          : "Lead · al giorno";
    return {
      tipo,
      top,
      base,
      val,
      y,
      etichette,
      righe,
      titolo,
      colore: verde ? VERDE : BORDEAUX,
      grad: `${idGradiente}-${k}`,
      gradDa: verde ? VERDE_CHIARO : BORDEAUX_CHIARO,
    };
  });
  const TOP_SPESA = TOP_BARRE + pannelli.length * (hBarre + STACCO);
  const BASE_SPESA = TOP_SPESA + H_SPESA;
  const H = BASE_SPESA + 32;

  const spesaMax = scalaPulita(Math.max(0, ...dati.map((d) => d.spesa)), false);
  const ySpesa = (v: number) => BASE_SPESA - (v / spesaMax) * H_SPESA;

  // Date sull'asse: una ogni `passoX` giorni, in base allo spazio reale per
  // giorno (~46px a etichetta). L'ultima c'è sempre; la precedente si salta
  // se le finirebbe addosso.
  const passoX = Math.max(1, Math.ceil(46 / slot));
  const mostraData = (i: number) => i === n - 1 || (i % passoX === 0 && n - 1 - i >= passoX);
  const puntiSpesa = dati.map((d, i) => `${xCentro(i)},${ySpesa(d.spesa)}`);
  const lineaSpesa = `M${puntiSpesa.join(" L")}`;
  const areaSpesa = `${lineaSpesa} L${xCentro(n - 1)},${BASE_SPESA} L${xCentro(0)},${BASE_SPESA} Z`;
  const ultimo = dati[n - 1];

  const sel = attivo != null ? dati[attivo] : null;
  const righeSpesa = [0, spesaMax / 2, spesaMax];
  const mostraLead = pannelli.includes("lead");
  const mostraAcq = pannelli.includes("acquisti");
  const descr = [mostraLead && "lead", mostraAcq && "acquisti", "spesa"].filter(Boolean).join(", ");

  return (
    <div ref={radice}>
      <div className="w-full">
        <div ref={area} className="relative" onMouseLeave={() => setAttivo(null)}>
          <svg
            viewBox={`0 0 ${W} ${H}`}
            width="100%"
            role="img"
            aria-label={`Andamento di ${descr} negli ultimi ${n} giorni. Vista tabella disponibile sotto il grafico.`}
            style={{ display: "block" }}
          >
            <defs>
              {barre.map((p) => (
                <linearGradient key={p.grad} id={p.grad} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={p.gradDa} />
                  <stop offset="100%" stopColor={p.colore} />
                </linearGradient>
              ))}
            </defs>

            {/* ── Pannelli a barre (lead / acquisti) ── */}
            {barre.map((p) => (
              <g key={`p-${p.tipo}`}>
                <TitoloPannello x={PAD_L} y={p.top - 16} testo={p.titolo} />
                {p.righe.map((v) => (
                  <RigaScala key={`g-${p.tipo}-${v}`} larghezza={W} y={p.y(v)} etichetta={formatNumero(v)} base={v === 0} />
                ))}
                {dati.map((d, i) => (
                  <path
                    key={`b-${p.tipo}-${d.giorno}`}
                    className="cdc-barra"
                    d={pathBarra(xCentro(i) - barW / 2, p.y(p.val(d)), barW, p.base)}
                    fill={`url(#${p.grad})`}
                    style={{ opacity: attivo == null || attivo === i ? 1 : 0.45, transition: "opacity .15s ease" }}
                  />
                ))}
                {Array.from(p.etichette).map((i) => (
                  <text
                    key={`v-${p.tipo}-${i}`}
                    className="cdc-etichetta"
                    x={xCentro(i)}
                    y={p.y(p.val(dati[i])) - 7}
                    textAnchor="middle"
                    fontSize={12}
                    fontWeight={500}
                    fill={INCHIOSTRO}
                    fontFamily="var(--font-jost), sans-serif"
                  >
                    {formatNumero(p.val(dati[i]))}
                  </text>
                ))}
              </g>
            ))}

            {/* ── Pannello spesa ── */}
            <TitoloPannello x={PAD_L} y={TOP_SPESA - 16} testo="Spesa Meta · al giorno" />
            {righeSpesa.map((v) => (
              <RigaScala key={`gs-${v}`} larghezza={W} y={ySpesa(v)} etichetta={formatEuro(v)} base={v === 0} />
            ))}
            <path className="cdc-area" d={areaSpesa} fill={TAUPE} opacity={0.1} />
            <path
              className="cdc-linea"
              d={lineaSpesa}
              fill="none"
              stroke={TAUPE}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            <circle
              className="cdc-etichetta"
              cx={xCentro(n - 1)}
              cy={ySpesa(ultimo.spesa)}
              r={4}
              fill={TAUPE}
              stroke={SUPERFICIE}
              strokeWidth={2}
            />
            <text
              className="cdc-etichetta"
              x={xCentro(n - 1) + 10}
              y={ySpesa(ultimo.spesa) + 4}
              fontSize={12}
              fontWeight={500}
              fill={INCHIOSTRO}
              fontFamily="var(--font-jost), sans-serif"
            >
              {formatEuro(ultimo.spesa)}
            </text>

            {/* ── Asse dei giorni (condiviso) ── */}
            {dati.map((d, i) =>
              mostraData(i) ? (
                <text
                  key={`x-${d.giorno}`}
                  x={xCentro(i)}
                  y={H - 10}
                  textAnchor="middle"
                  fontSize={11}
                  fill={attivo === i ? INCHIOSTRO : TESTO_TENUE}
                  fontFamily="var(--font-jost), sans-serif"
                >
                  {formatGiornoBreve(d.giorno)}
                </text>
              ) : null
            )}

            {/* ── Livello interattivo: mirino + punto del giorno attivo ── */}
            {sel && attivo != null && (
              <g pointerEvents="none">
                <line
                  x1={xCentro(attivo)}
                  x2={xCentro(attivo)}
                  y1={TOP_BARRE - 6}
                  y2={BASE_SPESA}
                  stroke="#B9AE9A"
                  strokeWidth={1}
                />
                <circle
                  cx={xCentro(attivo)}
                  cy={ySpesa(sel.spesa)}
                  r={4.5}
                  fill={TAUPE}
                  stroke={SUPERFICIE}
                  strokeWidth={2}
                />
              </g>
            )}
            {/* Zone di aggancio: tutta la colonna del giorno, su entrambi i pannelli */}
            {dati.map((d, i) => (
              <rect
                key={`h-${d.giorno}`}
                x={xCentro(i) - slot / 2}
                y={TOP_BARRE - 10}
                width={slot}
                height={BASE_SPESA - TOP_BARRE + 10}
                fill="transparent"
                tabIndex={0}
                role="button"
                aria-label={`${formatGiornoBreve(d.giorno)}: ${[
                  mostraLead && `${formatNumero(leadVal(d))} lead`,
                  mostraAcq && `${formatNumero(acqVal(d))} acquisti`,
                ]
                  .filter(Boolean)
                  .join(", ")}, ${formatEuro(d.spesa)} di spesa`}
                style={{ outline: "none", cursor: "default" }}
                onMouseEnter={() => setAttivo(i)}
                onFocus={() => setAttivo(i)}
                onBlur={() => setAttivo(null)}
              />
            ))}
          </svg>

          {/* Scheda del giorno: i valori comandano, l'etichetta segue */}
          {sel && attivo != null && (
            <div
              className="pointer-events-none absolute z-10 bg-card border border-bordo px-3.5 py-2.5"
              style={{
                left: `${Math.min(86, Math.max(14, (xCentro(attivo) / W) * 100))}%`,
                top: 0,
                transform: "translateX(-50%)",
                boxShadow: "0 12px 28px -14px rgba(44,36,32,.35)",
                minWidth: 150,
              }}
            >
              <p className="etichetta text-taupe text-[0.6rem] mb-1.5">{formatGiornoBreve(sel.giorno)}</p>
              {barre.map((p) => (
                <RigaScheda
                  key={`s-${p.tipo}`}
                  chiave={<span style={{ width: 10, height: 10, background: p.colore, display: "inline-block" }} />}
                  valore={formatNumero(p.val(sel))}
                  etichetta={
                    p.tipo === "acquisti"
                      ? sel.valoreAcquisti
                        ? `acquisti · ${formatEuro(sel.valoreAcquisti)}`
                        : "acquisti"
                      : hasCrm
                        ? `lead CRM · Meta ${formatNumero(sel.lead)}`
                        : "lead"
                  }
                />
              ))}
              <RigaScheda
                chiave={<span style={{ width: 12, height: 2, background: TAUPE, display: "inline-block" }} />}
                valore={formatEuro(sel.spesa)}
                etichetta="spesa"
              />
            </div>
          )}
        </div>
      </div>

      <div className="flex justify-end mt-2">
        <button
          onClick={() => setTabella((t) => !t)}
          aria-expanded={tabella}
          className="etichetta text-[0.6rem] text-taupe hover:text-bordeaux transizione"
        >
          {tabella ? "Nascondi tabella" : "Vedi i dati in tabella"}
        </button>
      </div>
      {tabella && (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-[0.75rem] text-inchiostro" style={{ fontVariantNumeric: "tabular-nums" }}>
            <thead>
              <tr className="etichetta text-taupe text-[0.6rem] text-left border-b border-bordo">
                <th className="py-1.5 pr-4 font-medium">Giorno</th>
                {mostraLead && (
                  <th className="py-1.5 pr-4 font-medium text-right">{hasCrm ? "Lead CRM" : "Lead"}</th>
                )}
                {mostraLead && hasCrm && <th className="py-1.5 pr-4 font-medium text-right">Lead Meta</th>}
                {mostraAcq && <th className="py-1.5 pr-4 font-medium text-right">Acquisti</th>}
                <th className="py-1.5 font-medium text-right">Spesa</th>
              </tr>
            </thead>
            <tbody>
              {dati.map((d) => (
                <tr key={`t-${d.giorno}`} className="border-b border-bordo/60">
                  <td className="py-1.5 pr-4">{formatGiornoBreve(d.giorno)}</td>
                  {mostraLead && <td className="py-1.5 pr-4 text-right">{formatNumero(leadVal(d))}</td>}
                  {mostraLead && hasCrm && <td className="py-1.5 pr-4 text-right">{formatNumero(d.lead)}</td>}
                  {mostraAcq && <td className="py-1.5 pr-4 text-right">{formatNumero(acqVal(d))}</td>}
                  <td className="py-1.5 text-right">{formatEuro(d.spesa)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function TitoloPannello({ x, y, testo }: { x: number; y: number; testo: string }) {
  return (
    <text
      x={x}
      y={y}
      fontSize={10}
      letterSpacing={1.5}
      fill={TAUPE}
      fontFamily="var(--font-jost), sans-serif"
      fontWeight={500}
    >
      {testo.toUpperCase()}
    </text>
  );
}

function RigaScala({ larghezza, y, etichetta, base }: { larghezza: number; y: number; etichetta: string; base: boolean }) {
  return (
    <g>
      <line x1={PAD_L} x2={larghezza - PAD_R} y1={y} y2={y} stroke={base ? "#D9D0BF" : GRIGLIA} strokeWidth={1} />
      <text
        x={PAD_L - 8}
        y={y + 3.5}
        textAnchor="end"
        fontSize={10}
        fill={TESTO_TENUE}
        fontFamily="var(--font-jost), sans-serif"
        style={{ fontVariantNumeric: "tabular-nums" }}
      >
        {etichetta}
      </text>
    </g>
  );
}

function RigaScheda({ chiave, valore, etichetta }: { chiave: React.ReactNode; valore: string; etichetta: string }) {
  return (
    <p className="flex items-center gap-2 leading-tight mt-1 first-of-type:mt-0">
      {chiave}
      <span className="cifra text-lg text-inchiostro">{valore}</span>
      <span className="text-[0.68rem] text-taupe">{etichetta}</span>
    </p>
  );
}
