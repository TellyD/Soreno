# Soreno

À garanties égales, choisir la solution la plus simple qui couvre tout le besoin. Avant d’ajouter du code, chercher ce qu’on peut réutiliser ou retirer.

- Répondre dans la langue de la demande, sans estimation de durée. Code et commentaires en anglais.
- Commit et push uniquement sur demande explicite. Ne jamais versionner de données locales ni de secrets. Commits en anglais à l’impératif : `type(scope): description`, sauf `Add X.Y.Z changelog` et `Release X.Y.Z`.
- Préserver Windows, macOS et Linux. Limiter les permissions Tauri au nécessaire et vérifier la compatibilité des licences avec la distribution MIT.
- Dans `src/` : logique pure dans `domain/`, orchestration dans `hooks/`, appels Tauri dans `data/`, composants partagés dans `components/ui/`. Le terminal reste émulé en Rust.
- Réutiliser les composants existants, sans shadcn ni `box-shadow`. Garder le focus visible et la taille Lucide pilotable par `size` ; réserver `--icon-size` aux groupes homogènes.
- Commenter les contraintes non évidentes. Pour une limite assumée : `shortcut: <limite>, <quand la revoir>`.

## Checks

- Cibler les vérifications. N’ajouter un test que pour un risque concret non couvert.
- Les tests sont du code à maintenir. Privilégier l’adaptation des tests existants. Tester les comportements observables, pas l’implémentation. Ne pas réimplémenter la logique métier dans les mocks. Si tester une correction simple exige une infrastructure disproportionnée, réexaminer l’approche avant de l’ajouter. Une correction ne justifie pas automatiquement un nouveau test.
- CSS local seul : relire le diff. Sinon, selon le changement : `npm test`, `npm run test:scripts` ou `cargo test` depuis `src-tauri/` pour Rust.
- Si `soreno-host` ou `soreno-cli` changent, reconstruire les binaires embarqués avec `npm run build:host` et les outils de la CI (`.github/workflows/quality.yml`). Si un commit est autorisé, y inclure les binaires modifiés avec les sources.
