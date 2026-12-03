/**
 * uiautomator 控件树解析（v1.1.29）。
 *
 * 输入是 `uiautomator dump` 生成的 XML（整棵树通常压成一行）：
 * ```xml
 * <hierarchy rotation="0">
 *   <node index="0" text="" resource-id="com.x:id/title" class="android.widget.TextView"
 *         package="com.x" content-desc="" clickable="false" enabled="true"
 *         bounds="[24,120][1056,210]" />
 * </hierarchy>
 * ```
 *
 * 输出是**扁平列表 + depth**，不是嵌套对象：
 *   树只用来渲染成缩进列表，扁平结构配 depth 正好够用，还省掉递归渲染；
 *   bounds 也能直接拿去画高亮框，不需要在树里找父子关系。
 *
 * 为什么自己写解析而不引 xml 库：结构固定到只有 `<node .../>` 一种标签，
 * 引一个解析器反而要处理命名空间、CDATA 这些本项目永远碰不到的东西。
 */

export interface UiBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface UiNode {
  /** 扁平列表下标，React key 用 */
  id: number;
  /** 缩进层级（hierarchy 的子节点是 0） */
  depth: number;
  text: string;
  desc: string;
  resourceId: string;
  cls: string;
  pkg: string;
  clickable: boolean;
  enabled: boolean;
  /** 屏幕像素坐标（设备分辨率，不是窗口坐标） */
  bounds: UiBounds;
}

export interface UiDump {
  nodes: UiNode[];
  /** 根节点的宽高 = 屏幕分辨率 */
  width: number;
  height: number;
  /** 屏幕旋转角（0/90/180/270） */
  rotation: number;
}

/** 取属性值（属性名带连字符，所以不能用普通对象解构） */
function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'));
  return m ? m[1] : '';
}

/** `[x1,y1][x2,y2]` → { x, y, w, h } */
export function parseBounds(raw: string): UiBounds {
  const m = raw.match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
  if (!m) return { x: 0, y: 0, w: 0, h: 0 };
  const [x1, y1, x2, y2] = m.slice(1).map((v) => parseInt(v, 10));
  return { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) };
}

export function parseUiDump(xml: string): UiDump {
  const nodes: UiNode[] = [];
  let depth = -1;
  let rotation = 0;
  const rot = xml.match(/<hierarchy[^>]*rotation="(\d+)"/i);
  if (rot) rotation = parseInt(rot[1], 10) || 0;

  // 逐个标签扫：`<node ...>` 入栈，`</node>` 出栈，自闭合直接当叶子
  const tagRe = /<node\b([^>]*?)(\/?)>|<\/node>/gi;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(xml))) {
    if (m[0] === '</node>') {
      depth -= 1;
      continue;
    }
    depth += 1;
    const tag = m[1] || '';
    const b = parseBounds(attr(tag, 'bounds'));
    nodes.push({
      id: nodes.length,
      depth: Math.max(0, depth),
      text: attr(tag, 'text'),
      desc: attr(tag, 'content-desc'),
      resourceId: attr(tag, 'resource-id'),
      cls: attr(tag, 'class'),
      pkg: attr(tag, 'package'),
      clickable: attr(tag, 'clickable') === 'true',
      enabled: attr(tag, 'enabled') !== 'false',
      bounds: b,
    });
    // 自闭合标签：层级立刻收回
    if (m[2] === '/') depth -= 1;
  }

  const root = nodes[0]?.bounds;
  return {
    nodes,
    width: root?.w ?? 0,
    height: root?.h ?? 0,
    rotation,
  };
}

/**
 * 生成 uiautomator2 风格的定位代码。
 *
 * 优先级：resource-id > text > content-desc > class+bounds。
 * 前三者跨分辨率稳定；都没有时只能给坐标 —— 换台设备就失效，所以要显式标出来。
 */
export function selectorFor(n: UiNode): { code: string; stable: boolean } {
  if (n.resourceId) return { code: `d(resourceId="${n.resourceId}")`, stable: true };
  if (n.text) return { code: `d(text="${n.text.replace(/"/g, '\\"')}")`, stable: true };
  if (n.desc) return { code: `d(description="${n.desc.replace(/"/g, '\\"')}")`, stable: true };
  const cx = Math.round(n.bounds.x + n.bounds.w / 2);
  const cy = Math.round(n.bounds.y + n.bounds.h / 2);
  return { code: `d.click(${cx}, ${cy})`, stable: false };
}
