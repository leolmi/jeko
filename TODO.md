# Da fare

- **Cambio della modalità durante un task**: vale dal prossimo gate o domanda, senza pausa;
  serve un messaggio server → runner.
- **Modifiche non salvate ai workflow**: oggi restano solo in memoria.
- **Messaggi a metà turno**: hook PostToolUse che legge i messaggi in attesa (file nella
  cartella del turno) e li passa a claude come contesto; senza strumenti restano in coda.
- **Pausa per limite d'uso**: con "hit your … limit · resets …" il task va in pausa invece di
  fallire (niente domanda sulla nota). Riprende da solo all'ora di reset sulla stessa sessione,
  oppure con il pulsante "Riprendi ora".
- **Un solo task per nota**: la ripresa dopo un errore (con `--resume`) e "nuova sessione"
  restano nello stesso task, senza crearne un altro né spostare le note. Una sessione nuova
  parte vuota e nella cronologia compare un separatore. Non serve un riassunto automatico:
  se serve, è l'operatore a farselo dare prima di cambiare sessione.
