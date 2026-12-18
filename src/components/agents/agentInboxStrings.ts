export const agentInboxStringsEn = {
  priorityView: "Inbox",
  prioritySections: {
    pinned: "Pinned",
    active: "Active",
    snoozed: "Snoozed",
    settled: "Settled",
  },
  showMoreSettled: (count: number) => `Show ${count} more`,
  priorityEmpty: "No session.",
  priorityIdle: "Nothing to handle.",
  settle: "Settle",
  unsettle: "Reopen",
  snooze: "Snooze",
  wake: "Wake",
  snoozePresets: {
    hour: "In 1 hour",
    hours: "In 3 hours",
    evening: "This evening",
    tomorrow: "Tomorrow",
    week: "Next week",
    indefinitely: "Indefinitely",
  },
  snoozeCustom: "Custom…",
  snoozeCustomTitle: "Snooze until",
  snoozeCustomDescription:
    "The session wakes earlier if it waits for you, fails or starts a new turn.",
  snoozeDate: "Date",
  snoozeDuration: "Duration",
  snoozeTime: "Time",
  previousMonth: "Previous month",
  nextMonth: "Next month",
  snoozeAmount: "Amount",
  snoozeUnit: "Unit",
  snoozeUnits: { minutes: "Minutes", hours: "Hours", days: "Days" },
  shortSpan: (count: number, unit: "minute" | "hour" | "day") =>
    `${count}${{ minute: "m", hour: "h", day: "d" }[unit]}`,
  justNow: "now",
  workingFor: (seconds: number) =>
    seconds < 60
      ? `${seconds}s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)}m`
        : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds / 60) % 60}m`,
  autoSettle: "Auto-settle",
  autoSettleDefault: "After 7 days idle, or a merged or closed PR/MR",
  autoSettleNever: "Never",
  sessionsSettled: (count: number) =>
    count === 1 ? "Session settled" : `${count} sessions settled`,
  settledOn: (date: string) => `Settled: ${date}`,
  deleteFrom: (date: string) => `Auto-delete after ${date}`,
  deletionPending: "Pending automatic cleanup",
  deletionDisabled: "Automatic deletion is off",
  settledProtection: {
    favorite: "Kept as a favorite",
    pinned: "Kept while pinned",
    automation: "Kept while linked to an automation",
    issue: "Kept while linked to an issue",
    selected: "Kept while selected",
    busy: "Kept while active or awaiting your attention",
    disconnected: "Kept while the SSH project is not connected",
    terminal: "Kept while the terminal is running",
  },
  settledSessionsDeleted: (count: number) =>
    count === 1
      ? "Old settled session deleted"
      : `${count} old settled sessions deleted`,
  sessionSnoozed: "Session snoozed",
  sessionUnpinned: "Session unpinned",
  undo: "Undo",
  statusPills: {
    approval: "Pending approval",
    input: "Awaiting input",
    failed: "Failed",
    working: "Working",
    woke: "Woke",
    done: "Done",
  },
  dismissWoke: "Dismiss Woke",
  projectsShelf: "Projects",
  limitInbox: (name: string) => `Limit the inbox to ${name}`,
  worktreeNotOpened: "not opened yet",
  repositoryCount: (count: number) =>
    count === 1 ? "1 repository" : `${count} repositories`,
  moreActions: "More actions",
};

export const agentInboxStringsFr: typeof agentInboxStringsEn = {
  priorityView: "Boîte de réception",
  prioritySections: {
    pinned: "Épinglées",
    active: "Actives",
    snoozed: "En pause",
    settled: "Terminées",
  },
  showMoreSettled: (count: number) => `Afficher ${count} de plus`,
  priorityEmpty: "Aucune session.",
  priorityIdle: "Rien à traiter.",
  settle: "Terminer",
  unsettle: "Rouvrir",
  snooze: "Mettre en pause",
  wake: "Réveiller",
  snoozePresets: {
    hour: "Dans 1 heure",
    hours: "Dans 3 heures",
    evening: "Ce soir",
    tomorrow: "Demain",
    week: "La semaine prochaine",
    indefinitely: "Sans limite",
  },
  snoozeCustom: "Personnalisé…",
  snoozeCustomTitle: "Mettre en pause jusqu’à",
  snoozeCustomDescription:
    "La session se réveille plus tôt si elle vous attend, échoue ou commence un nouveau tour.",
  snoozeDate: "Date",
  snoozeDuration: "Durée",
  snoozeTime: "Heure",
  previousMonth: "Mois précédent",
  nextMonth: "Mois suivant",
  snoozeAmount: "Quantité",
  snoozeUnit: "Unité",
  snoozeUnits: { minutes: "Minutes", hours: "Heures", days: "Jours" },
  shortSpan: (count: number, unit: "minute" | "hour" | "day") =>
    `${count} ${{ minute: "min", hour: "h", day: "j" }[unit]}`,
  justNow: "maintenant",
  workingFor: (seconds: number) =>
    seconds < 60
      ? `${seconds} s`
      : seconds < 3600
        ? `${Math.floor(seconds / 60)} min`
        : `${Math.floor(seconds / 3600)} h ${Math.floor(seconds / 60) % 60} min`,
  autoSettle: "Terminaison automatique",
  autoSettleDefault: "Après 7 jours d’inactivité, ou PR/MR fusionnée ou fermée",
  autoSettleNever: "Jamais",
  sessionsSettled: (count: number) =>
    count === 1 ? "Session terminée" : `${count} sessions terminées`,
  settledOn: (date: string) => `Terminée le ${date}`,
  deleteFrom: (date: string) => `Suppression à partir du ${date}`,
  deletionPending: "En attente du nettoyage automatique",
  deletionDisabled: "Suppression automatique désactivée",
  settledProtection: {
    favorite: "Conservée car en favori",
    pinned: "Conservée tant qu’elle est épinglée",
    automation: "Conservée tant qu’elle est liée à une automatisation",
    issue: "Conservée tant qu’elle est liée à une issue",
    selected: "Conservée tant qu’elle est sélectionnée",
    busy: "Conservée tant qu’elle est active ou requiert votre attention",
    disconnected: "Conservée tant que le projet SSH n’est pas connecté",
    terminal: "Conservée tant que le terminal est en cours d’exécution",
  },
  settledSessionsDeleted: (count: number) =>
    count === 1
      ? "Ancienne session terminée supprimée"
      : `${count} anciennes sessions terminées supprimées`,
  sessionSnoozed: "Session mise en pause",
  sessionUnpinned: "Session désépinglée",
  undo: "Annuler",
  statusPills: {
    approval: "Approbation en attente",
    input: "Réponse attendue",
    failed: "Échec",
    working: "En cours",
    woke: "Réveillée",
    done: "Terminé",
  },
  dismissWoke: "Effacer « Réveillée »",
  projectsShelf: "Projets",
  limitInbox: (name: string) => `Limiter la boîte à ${name}`,
  worktreeNotOpened: "pas encore ouvert",
  repositoryCount: (count: number) =>
    count === 1 ? "1 dépôt" : `${count} dépôts`,
  moreActions: "Plus d’actions",
};
