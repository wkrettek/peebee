#include <metal_stdlib>
using namespace metal;

struct Uniforms { float4 place, a, b, light; };
struct Point { float4 position [[position]]; float2 uv; };

vertex Point film_vertex(uint i [[vertex_id]], constant Uniforms &u [[buffer(0)]]) {
    float2 q = float2(i & 1u, i >> 1u);
    float2 p = u.place.xy + q * u.place.zw;
    return {float4(p.x * 2 - 1, 1 - p.y * 2, 0, 1), q};
}

fragment float4 film_colour(Point point [[stage_in]], constant Uniforms &u [[buffer(0)]],
                            texture2d<float> ty [[texture(0)]], texture2d<float> tu [[texture(1)]],
                            texture2d<float> tv [[texture(2)]], texture3d<float> table [[texture(3)]]) {
    constexpr sampler s(filter::linear, address::clamp_to_edge);
    float2 c = point.uv + u.b.zw;
    float y = (ty.sample(s, point.uv).r - u.b.y) * u.a.x;
    float cu = tu.sample(s, c).r - 128.0f / 255.0f;
    float cv = tv.sample(s, c).r - 128.0f / 255.0f;
    float3 rgb = saturate(float3(y + u.a.y * cv, y + u.a.z * cu + u.a.w * cv, y + u.b.x * cu));
    if (u.light.x > 0) {
        // Each 16-bit component in the table holds a value from 0 to 255.
        rgb = table.sample(s, (rgb * u.light.y + 0.5f) / (u.light.y + 1)).rgb * 257.0f;
    }
    // The UI draws in linear light. Metal applies sRGB when storing the result.
    return float4(select(rgb / 12.92f, powr((rgb + 0.055f) / 1.055f, 2.4f), rgb > 0.04045f), 1);
}
