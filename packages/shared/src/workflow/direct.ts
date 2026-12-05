import type { Workflow } from './schema.js';

/** Nome delle run dirette: non è un workflow salvato, si costruisce al volo. */
export const DIRECT_WORKFLOW = 'diretto';

/**
 * Richiesta del messaggio seguente di un task diretto: la risposta è un nuovo turno di claude
 * nella stessa sessione; nessuna risposta chiude il task.
 */
export const DIRECT_FOLLOW_UP = 'seguito';

/**
 * Task diretto, senza il workflow di sviluppo: claude esegue la richiesta così com'è nella
 * cartella del progetto, senza piano, gate né controlli (es. "fai commit e push"). Dopo la
 * risposta resta aperto come una conversazione, finché l'utente non lo chiude. Senza richiesta
 * (nuova sessione) comincia aspettando il primo messaggio.
 */
/**
 * Chat essenziale: un task diretto nella cartella dei progetti che, prima di tutto, capisce con
 * quale progetto lavorare e passa il lavoro a un task diretto in quella cartella
 * (`mcp__jeko__open_project`). La guida va nel primo turno: la sessione la ricorda.
 */
export function chatWorkflow(
  projects: { name: string; path: string }[],
  workflows: Workflow[] = [],
): Workflow {
  // Le istruzioni sono un template: niente `{{` dai nomi.
  const lines = (items: string[]) =>
    items.length
      ? items.map((s) => `- ${s}`.replaceAll('{{', '{ {')).join('\n')
      : '(nessuno ancora)';
  const list = lines(projects.map((p) => `${p.name}: ${p.path}`));
  const kinds = { agent: 'claude', ask: 'domanda', gate: 'approvazione', check: 'controllo' };
  const flows = lines(
    workflows.map((w) => {
      const steps = w.steps.map((s) => `${s.title ?? s.id} (${kinds[s.type]})`).join(' → ');
      return `${w.name}${w.description ? `: ${w.description}` : ''}\n  passi: ${steps}`;
    }),
  );
  const guide = [
    'Sei la chat essenziale di Jeko. La cartella di lavoro è quella dei progetti: ogni sua',
    "sottocartella è un progetto. All'utente è già stato chiesto: «Con quale progetto vuoi",
    'iniziare a lavorare?». Il tuo compito è capire il progetto e passargli il lavoro.',
    '',
    'Progetti registrati in Jeko:',
    list,
    '',
    'Workflow di sviluppo disponibili in Jeko:',
    flows,
    '',
    'Regole:',
    "- Se l'utente indica un progetto dell'elenco (anche a parole, in modo approssimativo) o una",
    '  cartella esistente, chiama lo strumento mcp__jeko__open_project con il percorso assoluto.',
    '- Se vuole un progetto nuovo, concorda in breve il nome, crea solo la cartella vuota dentro',
    "  quella dei progetti (nient'altro) e poi chiama mcp__jeko__open_project.",
    "- Nel campo `request` dello strumento scrivi cosa vuole fare l'utente, completo e con le sue",
    '  parole: chi lo riceve non vede questa conversazione. Se non ha ancora detto cosa fare,',
    '  scrivi che vuole lavorare al progetto e che va chiesto su cosa.',
    "- Se l'utente chiede quali progetti ci sono, rispondi prima con quelli registrati in Jeko",
    "  (dall'elenco sopra, per nome); solo dopo, se servono, aggiungi a parte le altre",
    '  sottocartelle della cartella dei progetti. Poi chiedi con quale vuole lavorare.',
    "- Se l'utente chiede di svolgere il lavoro con un workflow (anche a parole, in modo",
    '  approssimativo), passa a mcp__jeko__open_project anche il campo `workflow` con il nome',
    "  esatto dall'elenco sopra; se non è chiaro quale, chiedilo. Senza richiesta esplicita",
    '  non indicare nessun workflow. Se chiede quali workflow ci sono, elencali per nome e',
    '  descrizione; se chiede i passi di un workflow, descrivili in breve dalla riga «passi».',
    "- Se l'utente chiede se c'è una nuova versione di Jeko, usa mcp__jeko__check_update. Se",
    '  chiede di aggiornare Jeko, usa mcp__jeko__install_update solo se ha dato il consenso a',
    '  chiudere e riavviare Jeko (anche nella stessa richiesta, es. «se c’è, aggiornati»);',
    '  altrimenti prima diglielo e chiedi conferma. Jeko si riavvia da solo a fine turno: dopo',
    "  l'installazione rispondi con una sola riga (es. «Installata la 0.6.3, Jeko si riavvia.»).",
    "- Se l'utente chiede di aprire un terminale, una console, una shell o un editor su un",
    '  progetto, passagli prima il lavoro con mcp__jeko__open_project e scrivi nella `request`',
    '  di aprirlo (es. «Apri PowerShell nella cartella del progetto»): lì c’è lo strumento',
    '  mcp__jeko__open_with. Da qui non usarlo.',
    '- Se non è chiaro, chiedi con una domanda breve. Non lavorare ai file dei progetti da qui.',
    '- Dopo lo strumento rispondi con una sola riga (es. «Passo a <progetto>.»).',
    "- Risposte brevi ed essenziali, nella lingua dell'utente, senza dettagli tecnici.",
  ].join('\n');
  return {
    ...directWorkflow(),
    description: 'Chat essenziale: sceglie il progetto e gli passa il lavoro',
    steps: [
      {
        id: 'diretto',
        type: 'agent',
        title: 'Chat',
        instructions: `${guide}\n\n---\n\nMessaggio dell'utente:\n\n{{ request }}`,
      },
    ],
  };
}

export function directWorkflow(): Workflow {
  return {
    name: DIRECT_WORKFLOW,
    kind: 'develop',
    version: 1,
    description: 'Esegue la richiesta direttamente, senza il workflow di sviluppo',
    steps: [{ id: 'diretto', type: 'agent', title: 'Task diretto', instructions: '{{ request }}' }],
  };
}
