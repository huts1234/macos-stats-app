// SPDX-License-Identifier: GPL-3.0-or-later

import {AgendaWidgetContent} from './agenda-widget.js';
import {ComboWidgetContent} from './combo-widget.js';
import {CountdownWidgetContent} from './countdown-widget.js';
import {DateWidgetContent} from './date-widget.js';
import {FeaturedWidgetContent} from './featured-widget.js';
import {MonthWidgetContent} from './month-widget.js';

export function createWidgetContent(type, window) {
    switch (type) {
    case 'featured':
        return new FeaturedWidgetContent();
    case 'date':
        return new DateWidgetContent();
    case 'month':
        return new MonthWidgetContent();
    case 'combo':
        return new ComboWidgetContent(window);
    case 'agenda':
        return new AgendaWidgetContent(window);
    case 'countdown':
        return new CountdownWidgetContent();
    default:
        return new DateWidgetContent();
    }
}
