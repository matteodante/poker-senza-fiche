# Poker senza fiche

Le carte le mettete voi, le fiche le tiene il telefono. Si apre dal browser, senza account: tutti quelli che hanno il link vedono lo stesso tavolo in tempo reale.

- Poker all'italiana, Teresina con vela, Texas Hold'em. Si può cambiare gioco senza azzerare i conti.
- Fiche da 10c, 25c, 50c e 1 €. Entrata e ricariche da 10 €.
- Piatto, piatti laterali, all-in, conti di ognuno e annulla.
- Ogni tavolo ha il suo link e resta salvato.

## Giocare

Servono [Node.js](https://nodejs.org) 20 o successivo e `cloudflared` (su Mac: `brew install cloudflared`).

```sh
git clone https://github.com/matteodante/poker-senza-fiche.git
cd poker-senza-fiche
npm run gioca
```

Compare un indirizzo pubblico: aprilo, crea il tavolo e premi **Manda il link agli altri**. Il computer deve restare acceso finché giocate.

A ogni avvio l'indirizzo cambia, ma i tavoli restano salvati in `dati/`. Per riprenderne uno, metti il vecchio finale `/t/codice` dopo il nuovo indirizzo.

Chi ha il link di un tavolo può vederlo e modificarlo: mandalo solo a chi gioca.

## Indirizzo fisso

`npm start` avvia solo il server, da mettere dietro un tuo dominio o su un hosting con disco persistente.

| Variabile | Predefinito | |
|---|---|---|
| `PORT` | `4178` | porta |
| `HOST` | `127.0.0.1` | `0.0.0.0` per accettare connessioni esterne |
| `DATA_DIR` | `./dati` | dove salvare i tavoli |

Va avviato un solo processo per cartella dati.

## Codice

Nessuna dipendenza. `engine.js` contiene le regole, `server.js` i tavoli e la sincronizzazione, `public/` le pagine. Test: `npm test`.
