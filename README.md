# FIVEPACK — Gestionnaire de Packs FiveM

Application complète composée de :
- **Site Web & Panel Admin (`server/`)** : Inscription/connexion utilisateurs, vitrine dark gaming, panel d'administration pour uploader des packs FiveM avec les 3 options (`Supprimer les mods actuels pour les remplacer par le pack`, `Remplacer le data`, `Installer le ReShade dans le pack`).
- **Application Desktop C++ (`client/`)** : Client Windows natif Win32 + WebView2 + WinHTTP compilé en `FivePack.exe` avec connexion obligatoire et menu unique **Changement de pack**.
- **Design Figma** : Maquettes et tokens créés sur Figma.

## Compilation locale du client C++

```powershell
cmake -S client -B build -A x64 -DWEBVIEW2_DIR="<chemin vers Microsoft.Web.WebView2>" -DFIVEPACK_API_URL="https://votre-domaine.up.railway.app"
cmake --build build --config Release
```
