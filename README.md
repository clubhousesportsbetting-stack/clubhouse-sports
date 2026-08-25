# Clubhouse Sports 2.0

Owner-controlled football squares app.

## Roles

- OWNER: create/edit/delete games, draw numbers, lock/open games, update scores.
- PLAYER: create a player account, join games, claim/unclaim open squares, view scores.

## Render setup

Build Command:
npm install

Start Command:
npm start

Environment variables:
OWNER_USERNAME=Scrapofhoy30
OWNER_PASSWORD=your-private-owner-password

Do not commit the real owner password to GitHub.

## Persistence

This version stores data in `data/clubhouse.json`. For a production deployment with guaranteed persistence across Render restarts/redeploys, attach a persistent disk or replace the JSON store with a managed database such as PostgreSQL/Supabase/Firebase.
