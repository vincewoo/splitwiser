import React from 'react';
import { TagPill } from '../ui';

/**
 * Marks an itemized expense saved with a line nobody had
 * (`has_unknown_assignments`): that line's cost sits on the payer. Shown on
 * every list of expenses — a group's, Activity, a person's page — so a line
 * saved with "Save anyway" is not forgotten once the dialog closes. The
 * expense's details say which line and who covers it.
 */
const UnassignedPill: React.FC = () => (
    <TagPill tone="negative" className="flex-none">
        unassigned<span className="sr-only"> items</span>
    </TagPill>
);

export default UnassignedPill;
