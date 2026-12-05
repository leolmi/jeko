---
layout: default
title: Jeko
description: Tool di SDLC locale e personale per Windows, Linux e macOS, che lavora con il tuo Agent
lang: it
---

[English](../) · **Italiano**

Jeko è un'app desktop per Windows, Linux e macOS (anteprima) che gestisce i tuoi progetti e ci lavora sopra con il tuo **Agent** (oggi Claude Code), seguendo workflow di sviluppo che scegli tu. Tutto resta sul tuo computer: niente cloud, niente account.

[Scarica l'ultima versione](https://github.com/leolmi/jeko/releases/latest)

<video src="../jeko-demo.webm" poster="../jeko-progetti.png" controls muted playsinline style="width:100%"></video>

## Cosa fa

- **Chat**: Jeko si apre qui. Dici cosa vuoi fare e l'Agent trova il progetto e avvia il task; puoi continuare a scrivere mentre lavora.
- **Progetti**: l'elenco dei progetti seguiti, ognuno con il suo workflow, modello e impegno dell'Agent.
- **Workflow**: passi di sviluppo in YAML (agenti, controlli, gate di approvazione), versionati.
- **Run**: l'Agent lavora un turno alla volta; quando serve ti fa una domanda o si ferma a un gate e aspetta.
- **Note**: idee e problemi annotati al volo, per progetto o senza; quando vuoi diventano un task (o un progetto nuovo) con un clic.
- **Nuovi progetti**: li crea l'AI partendo da un template, poi entrano da soli nell'elenco.
- **Conoscenza del progetto**: in `.jeko/` di ogni progetto (descrizione, comandi, note), aggiornata dai workflow.
- **Accesso remoto**: segui e gestisci i task dal telefono, con messaggi cifrati ([come si configura](./accesso-remoto.html)).
- **Aggiornamenti automatici** dalle release di GitHub.

![Workflow](../jeko-workflow.png)

## Installazione

1. Servono **Node ≥ 22**, **Git** e un **Agent** nel PATH (oggi Claude Code).
2. **Windows**: scarica lo zip dall'[ultima release](https://github.com/leolmi/jeko/releases/latest), estrailo in una cartella e avvia `jeko.exe`. Non c'è nient'altro da installare.
3. **Linux e macOS (anteprima)**: lancia

   ```sh
   curl -fsSL https://github.com/leolmi/jeko/releases/latest/download/install.sh | sh
   ```

Le versioni successive arrivano da sole (Opzioni → Versione e aggiornamenti).

![Statistiche](../jeko-statistiche.png)

## Dati

Stanno in `%LOCALAPPDATA%\jeko\data` su Windows, `~/.local/share/jeko/data` su Linux e `~/Library/Application Support/jeko/data` su macOS. Per il backup basta copiare la cartella a Jeko chiuso.

## Per sviluppatori

Pacchetti, comandi e struttura sono nel [README](https://github.com/leolmi/jeko/blob/main/README.it.md).
