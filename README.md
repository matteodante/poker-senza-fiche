# Poker senza fiche

**Gioca: https://matteodante.github.io/poker-senza-fiche/**

Le carte le mettete voi, le fiche le tiene il telefono. Crei un tavolo, mandi il link e tutti vedono lo stesso tavolo in tempo reale. Niente account, niente da installare, nessun computer da lasciare acceso.

- Poker all'italiana (apertura fissa a coppia di J o meglio), Teresina con o senza vela, Texas Hold'em. Si può cambiare gioco senza azzerare i conti.
- Entrata iniziale e ricariche a scelta (5 €, 10 €, 20 €, 50 € o importo libero).
- Fiche da 10c, 25c, 50c, 1 € e 5 €, più puntate personalizzate (`Altro €`, ½ piatto, piatto, all-in).
- Piatto, piatti laterali coerenti, all-in, conti di ognuno, chi deve dare quanto a chi, annulla.
- Quanti tavoli vuoi, ognuno con il suo link.

## Come funziona

È una pagina statica. Ogni telefono tiene una copia del tavolo; le mosse passano, cifrate (AES-GCM + gzip), da quattro relay MQTT pubblici e gratuiti (basta che ne funzioni uno). La chiave sta nel link dopo il `#`, quindi i relay e GitHub non la ricevono.

Da sapere:

- Chi ha il link può vedere e modificare il tavolo: mandalo solo a chi gioca.
- Serve internet su ogni telefono.
- I relay sono servizi pubblici senza garanzie, e Safari può cancellare i dati di un sito che non apri da una settimana. Va bene per la serata, non come archivio: a fine partita salva i conti con uno screenshot.

## Codice

Nessuna dipendenza e nessuna compilazione. `money.js` gestisce centesimi e formati, `engine.js` le regole e la validazione, `sync.js` la sincronizzazione, `index.html`/`home.js` la pagina iniziale, `tavolo.html`/`tavolo.js` il tavolo.

```sh
npm start   # http://127.0.0.1:8000 (solo loopback, serve Node.js 22+)
npm test    # serve Node.js 22+
```

Per averne una copia tua fai un fork e attiva GitHub Pages sul ramo `main`.
