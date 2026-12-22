// SPDX-License-Identifier: GPL-3.0-or-later
//
// Ubuntu 会禁止用户级扩展覆盖 Ding 的会话模式扩展，因此这里用一个独立 UUID
// 继承系统 Ding，只把它的应用目录指向带“添加桌面小组件”菜单的补丁副本。

import GLib from 'gi://GLib';

import DING from '@DING_EXTENSION_URI@';

export default class MacosStatsDingWrapper extends DING {
    get path() {
        return GLib.build_filenamev([
            GLib.get_user_data_dir(), 'macos-stats', 'ding',
        ]);
    }
}
