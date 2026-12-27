/** A local calendar day as YYYY-MM-DD, and back */
export const toDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const fromDay = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    return y ? new Date(y, m - 1, d) : undefined;
};
const medium = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
/** A YYYY-MM-DD day as the person's locale writes it; '' when it isn't one */
export const showDay = (day: string) => {
    const d = fromDay(day);
    return d ? medium.format(d) : '';
};
/** <input type="time"> gives HH:MM when the seconds are zero */
export const withSeconds = (time: string) => (time.length === 5 ? `${time}:00` : time);
