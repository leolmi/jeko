# Da fare

- **Cambio della modalità durante un task**: vale dal prossimo gate o domanda, senza pausa;
  serve un messaggio server → runner.
- **Modifiche non salvate ai workflow**: oggi restano solo in memoria.
- **Messaggi a metà turno**: hook PostToolUse che legge i messaggi in attesa (file nella
  cartella del turno) e li passa a claude come contesto; senza strumenti restano in coda.
- **Pausa per limite d'uso**: con "hit your … limit · resets …" il task va in pausa invece di
  fallire (niente domanda sulla nota). Riprende da solo all'ora di reset sulla stessa sessione,
  oppure con il pulsante "Riprendi ora".
- **Task con workflow falliti**: per ora si chiudono. Per i task diretti la ripresa nello
  stesso task c'è già (ee23ab9).
