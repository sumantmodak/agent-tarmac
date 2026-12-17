interface Props {
  unreadOnly: boolean;
  onChange: (unreadOnly: boolean) => void;
}

export default function SessionFilter({ unreadOnly, onChange }: Props) {
  return (
    <div className="session-filter" role="group" aria-label="Session filter">
      <button
        type="button"
        aria-pressed={!unreadOnly}
        onClick={() => onChange(false)}
      >
        All sessions
      </button>
      <button
        type="button"
        aria-pressed={unreadOnly}
        onClick={() => onChange(true)}
      >
        Unread sessions
      </button>
    </div>
  );
}
