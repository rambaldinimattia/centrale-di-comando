// Codice del nodo Code `motore-confronto` (workflow n8n `agente-sentinella-core`).
// Check scritti: volume_lead, zero_lead_spesa, acquisti, spesa_giorno, cpl,
// campagne_issues, stanchezza, token, stato_account, erogazione, pixel_capi, sito.
// Copia versionata: la fonte di verità è il nodo in n8n; tienila allineata.
const out = [];
const items = $input.all();

// Dati dei nodi precedenti abbinati PER DISCENDENZA (pairedItem), non per
// posizione: se un cliente va in errore in volume-eventi e sparisce dal flusso,
// gli altri restano abbinati ai propri dati invece di scalare sul cliente dopo.
const abbinato = (nodo, i) => {
  try { return $(nodo).itemMatching(i)?.json; } catch (e) { return undefined; }
};

// Acquisti dal Pixel (clienti e-commerce): Meta riporta lo stesso acquisto con
// più action_type sovrapposti, quindi si prende il PRIMO presente in ordine di
// priorità, senza sommarli. Il primo è quello che Gestione Inserzioni mostra
// come risultato "Acquisti sul sito web".
const TIPI_ACQ = ['offsite_conversion.fb_pixel_purchase', 'omni_purchase', 'purchase', 'onsite_web_purchase'];
const primoTipo = (lista, tipi) => {
  for (const t of tipi) {
    const a = (lista || []).find(x => x.action_type === t);
    if (a) return Number(a.value) || 0;
  }
  return 0;
};

for (let i = 0; i < items.length; i++) {
  const cfg = abbinato('assegna-token', i);
  if (!cfg) continue; // origine sconosciuta: meglio nessuna riga che una col nome sbagliato
  const insights = abbinato('volume-eventi', i)?.data || [];
  const tok = abbinato('check-token', i)?.data || {};
  const campagne = items[i].json.data || [];

  // Insights per INSERZIONE (ultimi 7 giorni)
  const adRaw = abbinato('insights-ad', i)?.data || [];
  const perAd = adRaw.map(a => {
    const l = (a.actions || []).find(x => x.action_type === 'onsite_web_lead' || x.action_type === 'lead');
    return {
      ad: a.ad_name || 's.n.', camp: a.campaign_name || 's.n.',
      spend: Number(a.spend || 0), lead: l ? Number(l.value) : 0,
      acq: primoTipo(a.actions, TIPI_ACQ),
      impr: Number(a.impressions || 0), ctr: Number(a.ctr || 0),
      freq: Number(a.frequency || 0), cpm: Number(a.cpm || 0),
    };
  });
  const sprechi = perAd.filter(a => a.spend > 0 && a.lead === 0 && a.acq === 0).sort((x, y) => y.spend - x.spend);
  const produttive = perAd.filter(a => a.lead > 0).sort((x, y) => y.lead - x.lead);
  const perCpl = perAd.filter(a => a.lead > 0).map(a => ({ ...a, cpl: a.spend / a.lead })).sort((x, y) => y.cpl - x.cpl);
  const nome = a => `«${a.camp}» / «${a.ad}»`;

  const righe = [];

  // --- Dati lead/spesa per giorno ---
  const giorni = insights.map(g => {
    const a = (g.actions || []).find(x => x.action_type === 'onsite_web_lead' || x.action_type === 'lead');
    return {
      date: g.date_start, lead: a ? Number(a.value) : 0, spend: Number(g.spend || 0),
      acq: primoTipo(g.actions, TIPI_ACQ),
      // Valore degli acquisti: c'è solo se volume-eventi chiede anche `action_values`
      val: primoTipo(g.action_values, TIPI_ACQ),
    };
  });
  const ieri = giorni[giorni.length - 1] || { lead: 0, spend: 0, acq: 0, val: 0 };
  const prec = giorni.slice(0, -1);

  // --- Valutazione su FINESTRA di 7 giorni ---
  const FIN = 7;
  const recentDays = giorni.slice(-FIN);
  const baseDays = giorni.length > FIN ? giorni.slice(0, giorni.length - FIN) : giorni;
  const rate = baseDays.length ? baseDays.reduce((s, g) => s + g.lead, 0) / baseDays.length : 0;
  const nGiorni = recentDays.length;
  const leadWin = recentDays.reduce((s, g) => s + g.lead, 0);
  const spesaWin = recentDays.reduce((s, g) => s + g.spend, 0);
  const atteso = rate * nGiorni;
  const acqWin = recentDays.reduce((s, g) => s + g.acq, 0);
  const acqTot = giorni.reduce((s, g) => s + g.acq, 0);

  // CHECK 1: volume lead
  let e1 = 'OK';
  let det1 = `Lead ieri: ${ieri.lead} · ultimi ${nGiorni}gg: ${leadWin}`;
  if (leadWin > 0 && atteso >= 1) {
    const deltaW = ((leadWin - atteso) / atteso) * 100;
    if (deltaW <= Number(cfg.soglia_calo_eventi_crit)) e1 = 'CRITICO';
    else if (deltaW <= Number(cfg.soglia_calo_eventi_warn)) e1 = 'WARNING';
    det1 = `Lead ultimi ${nGiorni}gg: ${leadWin} vs ~${atteso.toFixed(1)} attesi (${deltaW.toFixed(0)}%)`;
  }
  if (e1 !== 'OK') {
    const parti = [];
    if (produttive[0]) parti.push(`i lead arrivano da ${nome(produttive[0])} (${produttive[0].lead})`);
    if (sprechi[0]) parti.push(`spende senza produrre ${nome(sprechi[0])} (${sprechi[0].spend.toFixed(0)}€)`);
    if (parti.length) det1 += ` · ${parti.join('; ')}`;
  }
  righe.push({ check: 'volume_lead', valore: ieri.lead, baseline: rate.toFixed(1), esito: e1, dettaglio: det1 });

  // CHECK 2: spesa senza lead sulla finestra
  // (non per chi vende: se arrivano acquisti la spesa sta producendo)
  if (spesaWin > 5 && leadWin === 0 && acqWin === 0 && atteso >= 2) {
    let det2 = `${nGiorni} giorni, ${spesaWin.toFixed(0)}€ spesi e ZERO lead (di solito ~${atteso.toFixed(1)}): verificare tracking e delivery`;
    if (sprechi[0]) det2 += ` · principale: ${nome(sprechi[0])} (${sprechi[0].spend.toFixed(0)}€)`;
    righe.push({ check: 'zero_lead_spesa', valore: 0, baseline: spesaWin.toFixed(0) + '€', esito: 'CRITICO', dettaglio: det2 });
  }

  // CHECK 2b: acquisti (clienti e-commerce). Scrive una riga solo se nel periodo
  // degli insights c'è almeno un acquisto: i clienti a lead non ne hanno.
  // serie_crm porta la serie giornaliera "giorno:acquisti:valore", così il
  // grafico della Centrale ha lo storico completo fin dal primo giro.
  if (acqTot > 0) {
    const rateAcq = baseDays.length ? baseDays.reduce((s, g) => s + g.acq, 0) / baseDays.length : 0;
    const attesoAcq = rateAcq * nGiorni;
    const valWin = recentDays.reduce((s, g) => s + g.val, 0);
    const cpa = acqWin > 0 ? spesaWin / acqWin : null;
    const roas = valWin > 0 && spesaWin > 0 ? valWin / spesaWin : null;
    let eA = 'OK';
    let detA = `Acquisti ieri: ${ieri.acq} · ultimi ${nGiorni}gg: ${acqWin}`;
    if (valWin > 0) detA += ` (${valWin.toFixed(0)}€)`;
    if (cpa != null) detA += ` · costo per acquisto ${cpa.toFixed(2)}€`;
    if (roas != null) detA += ` · ROAS ${roas.toFixed(2)}`;
    if (spesaWin > 5 && acqWin === 0 && attesoAcq >= 2) {
      eA = 'CRITICO';
      detA = `${nGiorni} giorni, ${spesaWin.toFixed(0)}€ spesi e ZERO acquisti (di solito ~${attesoAcq.toFixed(1)}): verificare Pixel (evento Purchase), checkout e delivery`;
    }
    righe.push({
      check: 'acquisti', valore: ieri.acq, baseline: ieri.val > 0 ? ieri.val.toFixed(2) : '',
      esito: eA, dettaglio: detA,
      serie_crm: giorni.map(g => `${g.date}:${g.acq}:${Math.round(g.val * 100) / 100}`).join(','),
    });
  }

  // CHECK 3: spesa vs tetto
  righe.push({ check: 'spesa_giorno', valore: ieri.spend, baseline: cfg.spesa_max_giorno,
    esito: ieri.spend > Number(cfg.spesa_max_giorno) ? 'WARNING' : 'OK',
    dettaglio: `Spesa ieri: ${ieri.spend}€ vs tetto ${cfg.spesa_max_giorno}€` });

  // CHECK 4: CPL fuori controllo
  const cplIeri = ieri.lead > 0 ? ieri.spend / ieri.lead : null;
  const spesaPrec = prec.reduce((s, g) => s + g.spend, 0);
  const leadPrec = prec.reduce((s, g) => s + g.lead, 0);
  const cplMedio = leadPrec > 0 ? spesaPrec / leadPrec : null;
  if (cplIeri && cplMedio && leadPrec >= 3) {
    const dCpl = ((cplIeri - cplMedio) / cplMedio) * 100;
    let det4 = `CPL ieri: ${cplIeri.toFixed(2)}€ vs media ${cplMedio.toFixed(2)}€ (${dCpl.toFixed(0)}%)`;
    if (dCpl >= 80 && perCpl[0]) det4 += ` · peggiore: ${nome(perCpl[0])} (${perCpl[0].cpl.toFixed(2)}€)`;
    righe.push({ check: 'cpl', valore: cplIeri.toFixed(2), baseline: cplMedio.toFixed(2),
      esito: dCpl >= 80 ? 'WARNING' : 'OK', dettaglio: det4 });
  }

  // CHECK 5: stato campagne e problemi delivery
  // Contano solo le campagne ACCESE DA NOI: interruttore `status` = ACTIVE.
  // Non basta effective_status: una campagna spenta da noi ma con un problema
  // Meta risulta WITH_ISSUES, non PAUSED. Serve `status` nei fields della
  // chiamata alle campagne; se mancasse, si ricade sul solo effective_status.
  const accese = campagne.filter(c =>
    (c.status === undefined || c.status === 'ACTIVE') &&
    (c.effective_status === 'ACTIVE' || c.effective_status === 'WITH_ISSUES'));
  const conProblemi = accese.filter(c => c.effective_status === 'WITH_ISSUES' || (c.issues_info || []).length > 0);
  const valoreCamp = accese.length + '/' + conProblemi.length;
  if (accese.length === 0) {
    righe.push({ check: 'campagne_issues', valore: valoreCamp, baseline: 0, esito: 'CRITICO', dettaglio: 'Nessuna campagna attiva sull\'account' });
  } else if (conProblemi.length > 0) {
    righe.push({ check: 'campagne_issues', valore: valoreCamp, baseline: 0, esito: 'CRITICO',
      dettaglio: `Campagne con problemi: ${conProblemi.map(c => c.name + ' (' + ((c.issues_info || [])[0]?.error_summary || 'issue') + ')').join('; ')}` });
  } else {
    righe.push({ check: 'campagne_issues', valore: valoreCamp, baseline: 0, esito: 'OK', dettaglio: `${accese.length} campagne attive, nessun problema di delivery` });
  }

  // CHECK 7: stanchezza creatività (frequenza alta / CTR sotto la media dell'account)
  const spenders = perAd.filter(a => a.spend > 5 && a.impr > 0);
  const imprTot = spenders.reduce((s, a) => s + a.impr, 0);
  const ctrMedio = imprTot > 0 ? spenders.reduce((s, a) => s + a.ctr * a.impr, 0) / imprTot : 0;
  const stanche = spenders.filter(a => a.freq >= 4 || (a.freq >= 3 && ctrMedio > 0 && a.ctr < ctrMedio * 0.6));
  if (stanche.length > 0) {
    const lista = stanche.sort((x, y) => y.freq - x.freq).slice(0, 3)
      .map(a => `${nome(a)} (freq ${a.freq.toFixed(1)}, CTR ${a.ctr.toFixed(2)}%)`).join('; ');
    righe.push({ check: 'stanchezza', valore: stanche.length, baseline: ctrMedio.toFixed(2) + '%', esito: 'WARNING',
      dettaglio: `Creatività da rinnovare (frequenza alta/CTR in calo): ${lista}` });
  }

  // CHECK 6: token
  if (!tok.is_valid) righe.push({ check: 'token', valore: 'invalid', baseline: '-', esito: 'CRITICO', dettaglio: 'Token NON valido' });
  else if (Number(tok.expires_at) === 0) righe.push({ check: 'token', valore: 'valido', baseline: 'mai', esito: 'OK', dettaglio: 'Token valido, nessuna scadenza' });
  else {
    const gg = Math.floor((tok.expires_at * 1000 - Date.now()) / 86400000);
    righe.push({ check: 'token', valore: 'valido', baseline: gg + 'gg', esito: gg < Number(cfg.giorni_token_warn) ? 'WARNING' : 'OK', dettaglio: `Token valido, scade tra ${gg} giorni` });
  }

  // CHECK 8: stato account pubblicitario (disabilitato / pagamento / limite spesa)
  try {
    const acc = await this.helpers.httpRequest({
      method: 'GET',
      url: `https://graph.facebook.com/v21.0/${cfg.ad_account_id}`,
      qs: { fields: 'account_status,disable_reason,spend_cap,amount_spent', access_token: cfg.meta_token },
      json: true,
    });
    const STATUS = {1:'attivo',2:'DISABILITATO',3:'NON SALDATO',7:'in revisione rischio',8:'in attesa pagamento',9:'periodo di grazia',100:'in chiusura',101:'CHIUSO'};
    const DISABLE = {1:'violazione policy',2:'revisione IP',3:'problema di pagamento',4:'account chiuso',5:'revisione AFC',7:'chiusura permanente'};
    const st = Number(acc.account_status);
    const cap = Number(acc.spend_cap || 0);
    const spent = Number(acc.amount_spent || 0);
    let e8 = 'OK', det8 = 'Account attivo';
    if (st !== 1) {
      const motivo = DISABLE[Number(acc.disable_reason)] ? ` (${DISABLE[Number(acc.disable_reason)]})` : '';
      e8 = 'CRITICO';
      det8 = `Account ${STATUS[st] || st}${motivo}: campagne a rischio stop`;
    } else if (cap > 0 && spent >= cap) {
      e8 = 'CRITICO';
      det8 = 'Limite di spesa dell\'account raggiunto: le campagne si fermano';
    } else if (cap > 0 && spent >= cap * 0.9) {
      e8 = 'WARNING';
      det8 = `Vicino al limite di spesa (${Math.round(spent / cap * 100)}%)`;
    }
    righe.push({ check: 'stato_account', valore: STATUS[st] || String(st), baseline: '', esito: e8, dettaglio: det8 });
  } catch (err) {}

  // CHECK 9: erogazione — l'inserzione spende il budget o si è fermata?
  // Confronta la spesa di ieri con il budget giornaliero degli ad set ACCESI.
  // Se il budget non è leggibile (budget a vita), usa la spesa media dei 7 giorni prima.
  try {
    const res = await this.helpers.httpRequest({
      method: 'GET',
      url: `https://graph.facebook.com/v21.0/${cfg.ad_account_id}/adsets`,
      qs: {
        fields: 'name,daily_budget,campaign{id,daily_budget}',
        filtering: JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }]),
        limit: 200,
        access_token: cfg.meta_token,
      },
      json: true,
    });
    const adsets = res.data || [];
    // Budget dell'ad set; se usa il budget di campagna (CBO) conta quello della campagna, una volta sola
    let budget = 0;
    const campagneCbo = new Set();
    for (const s of adsets) {
      if (Number(s.daily_budget) > 0) {
        budget += Number(s.daily_budget) / 100; // Meta restituisce i budget in centesimi
      } else if (s.campaign && Number(s.campaign.daily_budget) > 0 && !campagneCbo.has(s.campaign.id)) {
        campagneCbo.add(s.campaign.id);
        budget += Number(s.campaign.daily_budget) / 100;
      }
    }
    const prec7 = prec.slice(-7);
    const mediaSpesa = prec7.length ? prec7.reduce((s, g) => s + g.spend, 0) / prec7.length : 0;
    const previsto = budget > 0 ? budget : mediaSpesa;
    const fonte = budget > 0 ? 'budget giornaliero' : 'media spesa 7gg';
    // Nessun ad set acceso (cliente in pausa per scelta) o importi trascurabili: niente controllo
    if (adsets.length > 0 && previsto >= 5) {
      const quota = ieri.spend / previsto;
      const pct = Math.round(quota * 100);
      const e9 = quota < 0.3 ? 'CRITICO' : quota < 0.6 ? 'WARNING' : 'OK';
      let det9 = `Erogazione ieri al ${pct}% del previsto: ${ieri.spend.toFixed(0)}€ su ${previsto.toFixed(0)}€ (${fonte})`;
      if (e9 !== 'OK') det9 += ' · inserzioni ferme, in revisione o con budget esaurito';
      righe.push({ check: 'erogazione', valore: pct + '%', baseline: previsto.toFixed(0), esito: e9, dettaglio: det9 });
    }
  } catch (err) {}

  // Visite registrate dal Pixel negli ultimi 3 giorni (usate anche dal CHECK 11)
  let visitePixel = 0;
  const quando = (ore) => ore < 1 ? 'meno di un\'ora fa' : ore === 1 ? '1 ora fa' : ore < 48 ? `${ore} ore fa` : `${Math.floor(ore / 24)} giorni fa`;

  // CHECK 10: tracciamento (Pixel) — i click verso il sito diventano visite
  // registrate dal Pixel? Click in uscita ma zero "visualizzazioni pagina di
  // destinazione" = pixel tolto dalla pagina o sito che non carica. In più, se
  // il Pixel è leggibile, da quante ore non riceve eventi. Solo per chi manda
  // traffico al sito: i clienti con soli moduli Meta (instant form) non hanno
  // click in uscita e non ricevono questa riga.
  try {
    const ins = await this.helpers.httpRequest({
      method: 'GET',
      url: `https://graph.facebook.com/v21.0/${cfg.ad_account_id}/insights`,
      qs: { fields: 'spend,outbound_clicks,actions', date_preset: 'last_3d', access_token: cfg.meta_token },
      json: true,
    });
    const r0 = (ins.data || [])[0] || {};
    const uscita = primoTipo(r0.outbound_clicks, ['outbound_click']);
    const visite = primoTipo(r0.actions, ['landing_page_view', 'omni_landing_page_view']);
    visitePixel = visite;
    let pixel = null; // il pixel dell'account che ha ricevuto eventi più di recente
    try {
      const px = await this.helpers.httpRequest({
        method: 'GET',
        url: `https://graph.facebook.com/v21.0/${cfg.ad_account_id}/adspixels`,
        qs: { fields: 'id,name,last_fired_time', access_token: cfg.meta_token },
        json: true,
      });
      for (const p of px.data || []) {
        const t = Date.parse(String(p.last_fired_time || '').replace(/\+0000$/, 'Z'));
        if (Number.isFinite(t) && (!pixel || t > pixel.t)) pixel = { nome: p.name || p.id, t };
      }
    } catch (err) {} // pixel non condiviso con l'utente di sistema: si usa solo il confronto click/visite
    if (uscita >= 10 || pixel) {
      const oreMuto = pixel ? Math.floor((Date.now() - pixel.t) / 3600000) : null;
      const quota = uscita > 0 ? visite / uscita : null;
      let e10 = 'OK';
      let det10 = uscita > 0
        ? `Ultimi 3 giorni: ${uscita} click verso il sito, ${visite} visite registrate dal Pixel (${Math.round((quota || 0) * 100)}%)`
        : 'Nessun click verso il sito negli ultimi 3 giorni';
      if (pixel) det10 += ` · Pixel «${pixel.nome}»: ultimo evento ${quando(oreMuto)}`;
      if (uscita >= 30 && visite === 0) {
        e10 = 'CRITICO';
        det10 = `${uscita} click verso il sito negli ultimi 3 giorni ma NESSUNA visita registrata dal Pixel: pixel tolto dalla pagina o sito che non carica`;
      } else if (pixel && oreMuto >= 48 && uscita >= 10) {
        e10 = 'CRITICO';
        det10 = `Il Pixel «${pixel.nome}» non riceve eventi da ${oreMuto < 48 ? `${oreMuto} ore` : `${Math.floor(oreMuto / 24)} giorni`} mentre le inserzioni mandano traffico al sito (${uscita} click in 3 giorni): tracciamento interrotto`;
      } else if (uscita >= 50 && quota < 0.3) {
        e10 = 'WARNING';
        det10 = `Solo il ${Math.round(quota * 100)}% dei click arriva alla pagina (${visite} visite su ${uscita} click in 3 giorni): sito lento o Pixel che si carica tardi`;
      }
      righe.push({
        check: 'pixel_capi', valore: `${visite}/${uscita}`,
        baseline: oreMuto != null ? `${oreMuto}h` : '', esito: e10, dettaglio: det10,
      });
    }
  } catch (err) {}

  // CHECK 11: sito / landing raggiungibile. Le pagine si prendono dalla colonna
  // di config `url_sito` (una o più, separate da virgola); se è vuota, dai link
  // delle inserzioni attive (massimo 3 pagine diverse). CRITICO se la pagina non
  // risponde, non esiste o va in errore; WARNING se è molto lenta o blocca il
  // controllo automatico.
  try {
    let pagine = String(cfg.url_sito || '').split(',').map(x => x.trim()).filter(x => /^https?:\/\//i.test(x));
    if (pagine.length === 0) {
      const ads = await this.helpers.httpRequest({
        method: 'GET',
        url: `https://graph.facebook.com/v21.0/${cfg.ad_account_id}/ads`,
        qs: {
          fields: 'creative{link_url,object_story_spec,asset_feed_spec}',
          filtering: JSON.stringify([{ field: 'effective_status', operator: 'IN', value: ['ACTIVE'] }]),
          limit: 50,
          access_token: cfg.meta_token,
        },
        json: true,
      });
      const link = [];
      for (const a of ads.data || []) {
        const c = a.creative || {};
        const oss = c.object_story_spec || {};
        link.push(c.link_url, oss.link_data?.link, oss.link_data?.call_to_action?.value?.link,
          oss.video_data?.call_to_action?.value?.link, oss.template_data?.link);
        for (const u of c.asset_feed_spec?.link_urls || []) link.push(u.website_url);
      }
      const social = /(facebook\.com|fb\.me|instagram\.com|wa\.me|whatsapp\.com|m\.me|messenger\.com)/i;
      const viste = new Set();
      for (const u of link) {
        if (!u || !/^https?:\/\//i.test(u) || social.test(u)) continue;
        const pulita = u.split('#')[0].split('?')[0];
        if (!viste.has(pulita)) viste.add(pulita);
      }
      pagine = Array.from(viste).slice(0, 3);
    }
    if (pagine.length > 0) {
      const problemi = [];
      let peggiore = 'OK', lenta = 0, ok = 0;
      const RANGO = { OK: 0, WARNING: 1, CRITICO: 2 };
      for (const url of pagine) {
        const t0 = Date.now();
        let esitoP = 'OK', nota = '';
        try {
          const res = await this.helpers.httpRequest({
            method: 'GET', url, returnFullResponse: true, ignoreHttpStatusErrors: true, timeout: 20000,
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', Accept: 'text/html' },
          });
          const sec = (Date.now() - t0) / 1000;
          lenta = Math.max(lenta, sec);
          const st = Number(res.statusCode);
          if (st >= 500 || st === 404 || st === 410) { esitoP = 'CRITICO'; nota = `errore ${st}`; }
          else if (st >= 400 && visitePixel >= 10) { esitoP = 'OK'; nota = ''; } // blocca i controlli automatici, ma il Pixel registra visite vere
          else if (st >= 400) { esitoP = 'WARNING'; nota = `risponde ${st} (forse blocca i controlli automatici: aprila a mano)`; }
          else if (sec > 8) { esitoP = 'WARNING'; nota = `lenta: ${sec.toFixed(1)} secondi`; }
        } catch (err) {
          esitoP = 'CRITICO';
          nota = /timeout|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(String(err.message)) ? 'non risponde (oltre 20 secondi)' : 'non raggiungibile';
        }
        if (esitoP === 'OK') ok++;
        else problemi.push(`${url} ${nota}`);
        if (RANGO[esitoP] > RANGO[peggiore]) peggiore = esitoP;
      }
      const det11 = problemi.length === 0
        ? `${pagine.length === 1 ? 'Pagina raggiungibile' : `${pagine.length} pagine raggiungibili`} (${lenta.toFixed(1)}s la più lenta): ${pagine.join(', ')}`
        : `Pagina con problemi: ${problemi.join('; ')}`;
      righe.push({ check: 'sito', valore: `${ok}/${pagine.length}`, baseline: lenta.toFixed(1) + 's', esito: peggiore, dettaglio: det11 });
    }
  } catch (err) {}

  for (const o of righe) {
    out.push({ json: { timestamp: new Date().toISOString(), agente: 'sentinella', cliente: cfg.cliente, ...o, alert_inviato: false } });
  }
}

return out;
