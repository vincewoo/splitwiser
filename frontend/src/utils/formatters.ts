/**
 * Formatting utilities for money, dates, and user names
 */

// Cache for Intl.NumberFormat instances to avoid expensive recreation
const numberFormatters = new Map<string, Intl.NumberFormat>();

/**
 * Format a monetary amount with currency
 */
export const formatMoney = (amount: number, currency: string): string => {
    let formatter = numberFormatters.get(currency);
    if (!formatter) {
        formatter = new Intl.NumberFormat('en-US', {
            style: 'currency',
            currency: currency
        });
        numberFormatters.set(currency, formatter);
    }
    return formatter.format(amount / 100);
};

// Cache for Intl.DateTimeFormat instances
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Format a date string into a readable format
 */
export const formatDate = (dateStr: string, options?: Intl.DateTimeFormatOptions): string => {
    const defaultOptions: Intl.DateTimeFormatOptions = {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    };

    // Parse date string to avoid timezone issues
    // If it's a plain YYYY-MM-DD, parse as local date not UTC
    let date: Date;
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        const [year, month, day] = dateStr.split('-').map(Number);
        date = new Date(year, month - 1, day);
    } else {
        // For ISO strings with time, still use local display
        date = new Date(dateStr);
    }

    // Safety check for invalid dates to match toLocaleDateString behavior
    if (isNaN(date.getTime())) {
        return 'Invalid Date';
    }

    const opts = options || defaultOptions;
    // Create a stable cache key. JSON.stringify is fast enough for small option objects
    // compared to Intl.DateTimeFormat instantiation.
    const cacheKey = JSON.stringify(opts);

    let formatter = dateTimeFormatters.get(cacheKey);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('en-US', opts);
        dateTimeFormatters.set(cacheKey, formatter);
    }

    return formatter.format(date);
};

/**
 * Format a date for input fields (YYYY-MM-DD)
 */
export const formatDateForInput = (date: Date = new Date()): string => {
    // Use local date components to avoid timezone issues
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/**
 * Format a per-item share percentage: integer when whole, otherwise one decimal
 * (e.g. 50 -> "50", 33.333 -> "33.3").
 */
export const formatItemPercent = (percent: number): string => {
    const rounded = Math.round(percent * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}` : `${rounded.toFixed(1)}`;
};

/**
 * Get display name for a user, showing "You" for current user
 */
export const getUserDisplayName = (
    userId: number,
    userName: string,
    currentUserId: number
): string => {
    return userId === currentUserId ? 'You' : userName;
};

const SPLIT_LABEL: Record<string, string> = {
    EQUAL: 'Split equally',
    EXACT: 'Split by exact amounts',
    // The form saves 'PERCENT'; 'PERCENTAGE' is the API docs' and older rows'.
    PERCENT: 'Split by percentage',
    PERCENTAGE: 'Split by percentage',
    SHARES: 'Split by shares',
    ITEMIZED: 'Split by items',
};

/** Money received is shared out, not split up — same shapes, reversed flow. */
const SHARE_LABEL: Record<string, string> = {
    EQUAL: 'Shared equally',
    EXACT: 'Shared by exact amounts',
    PERCENT: 'Shared by percentage',
    PERCENTAGE: 'Shared by percentage',
    SHARES: 'Shared by shares',
    ITEMIZED: 'Shared by items',
};

/**
 * How an expense was divided, in words: "Split equally", "Shared by shares".
 * The API's split_type is an enum code and never reaches the screen as-is.
 */
export const splitTypeLabel = (splitType: string | null | undefined, income = false): string => {
    const labels = income ? SHARE_LABEL : SPLIT_LABEL;
    return labels[splitType ?? 'EQUAL'] ?? (income ? 'Shared' : 'Split');
};

/**
 * The method alone, for a row already labelled "Split" or "Shared":
 * "Equally", "By shares".
 */
export const splitMethodLabel = (splitType: string | null | undefined): string => {
    const method = splitTypeLabel(splitType).replace(/^Split\s*/, '');
    return method ? method[0].toUpperCase() + method.slice(1) : 'Custom';
};
