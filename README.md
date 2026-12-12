# RouteWatch

**RouteWatch** is a mobile-first progressive web app (PWA) for logging public-place vehicle encounters, detecting repeat sightings across routes, and visualizing encounter hotspot zones on an interactive map.

## Key Features

- **Freeze-Frame Capture & Vehicle Identification**: Captures a single camera frame with GPS coordinates and identifies vehicle make, model, color, body type, and visible license plate text via server-side vision analysis.
- **Repeat-Sighting Matching & Log**: Groups sightings into vehicle profiles, flags repeat encounters across locations and days, and supports semantic search and visual similarity lookups.
- **Interactive Map & Route Hotspot Density Layer**: Displays encounter markers, user route breadcrumbs, and spatial hotspot risk zones showing frequent encounter corridors.
- **On-Device Storage & Cross-Device Cloud Sync**: Saves vehicle profiles, thumbnails, and GPS logs locally in IndexedDB, with optional per-user Google sign-in sync to Cloud Firestore.
- **Encrypted Portable Backups**: Export and restore password-protected `.stbak` backups encrypted locally with AES-256-GCM + gzip, plus JSON and CSV exports.

## Tech Stack

- **Frontend**: React 19, TypeScript, Tailwind CSS v4, Vite, `vite-plugin-pwa`, `@vis.gl/react-google-maps`
- **Backend**: Express + TypeScript (`server.ts`) proxying `@google/genai` vision requests
- **Storage**: Browser IndexedDB + optional Firebase Auth & Cloud Firestore

## Environment Variables

Configure these variables in `.env` (see `.env.example`):

- `GEMINI_API_KEY` — Server-side API key for vehicle image analysis
- `VITE_GOOGLE_MAPS_API_KEY` — Google Maps JavaScript API key for interactive mapping
- `APP_URL` — Public application origin URL

## Scripts

- `npm run dev` — Start the Express + Vite development server on port `3000`
- `npm run build` — Build the production client bundle
- `npm start` — Run the production server (`node server.ts`)
- `npm run lint` — Type-check with TypeScript (`tsc --noEmit`)
