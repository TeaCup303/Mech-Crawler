export function subtract(a, b) {
    return {
        x: a.x - b.x,
        y: a.y - b.y,
        z: a.z - b.z
    };
}

export function add(a, b) {
    return {
        x: a.x + b.x,
        y: a.y + b.y,
        z: a.z + b.z
    };
}

export function multiply(v, scalar) {
    return {
        x: v.x * scalar,
        y: v.y * scalar,
        z: v.z * scalar
    };
}

export function magnitude(v) {
    return Math.sqrt(
        v.x * v.x +
        v.y * v.y +
        v.z * v.z
    );
}

export function normalize(v) {
    const length = magnitude(v);

    if (length < 0.0001) {
        return { x: 0, y: 0, z: 0 };
    }

    return multiply(v, 1 / length);
}

export function clampMagnitude(v, max) {
    const length = magnitude(v);

    if (length <= max) {
        return v;
    }

    return multiply(v, max / length);
}
