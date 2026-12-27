# Poker senza fiche

**Gioca: https://matteodante.github.io/poker-senza-fiche/**

Le carte le mettete voi, le fiche le tiene il telefono. Crei un tavolo, mandi il link e tutti vedono lo stesso tavolo in tempo reale. Niente account, niente da installare, nessun computer da lasciare acceso.

- Poker all'italiana, Teresina con vela, Texas Hold'em. Si può cambiare gioco senza azzerare i conti.
- Fiche da 10c, 25c, 50c, 1 € e 5 €, più puntate personalizzate (`Altro €`, ½ piatto, piatto, all-in).
- Entrata iniziale e ricariche a scelta (5 €, 10 €, 20 €, 50 € o importo libero).
- Piatto, piatti laterali, all-in, conti di ognuno, chi deve dare quanto a chi, annulla.
- Quanti tavoli vuoi, ognuno con il suo link.

## Come funziona

È una pagina statica. Ogni telefono tiene una copia del tavolo; le mosse passano, cifrate, da quattro relay MQTT pubblici e gratuiti (basta che ne funzioni uno). La chiave sta nel link dopo il `#`, quindi i relay e GitHub non la ricevono.

Da sapere:

- Chi ha il link può vedere e modificare il tavolo: mandalo solo a chi gioca.
- Serve internet su ogni telefono.
- I relay sono servizi di prova, senza garanzie, e Safari può cancellare i dati di un sito che non apri da una settimana. Va bene per la serata, non come archivio: a fine partita salva i conti con uno screenshot.

## Codice

Nessuna dipendenza e nessuna compilazione. `engine.js` contiene le regole, `sync.js` la sincronizzazione, `index.html` e `home.js` la pagina iniziale, `tavolo.html` e `tavolo.js` il tavolo.

```sh
npm start   # http://localhost:8000, serve python3
npm test    # serve Node.js 22 o successivo
```

Per averne una copia tua fai un fork e attiva GitHub Pages sul ramo `main`.
