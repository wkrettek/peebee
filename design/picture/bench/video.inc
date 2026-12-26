// Prototype: planar video drawn by its own pass, under the UI pass.
typedef struct { WGPUTexture t[3]; WGPUBindGroup bg; } VidSet;
static struct { WGPURenderPipeline pso; WGPUBindGroupLayout bgl; VidSet set[3]; uint32_t w,h,at; bool on, shown; } V;
double B_acquire, B_submit, B_present;
static double b_ms(void){ return (double)now_ns()/1e6; }
static WGPUPresentMode bench_mode(void){ const char*m=getenv("MODE"); if(m&&!strcmp(m,"mailbox"))return WGPUPresentMode_Mailbox; if(m&&!strcmp(m,"immediate"))return WGPUPresentMode_Immediate; return WGPUPresentMode_Fifo; }
static const char VW[] =
"@group(0) @binding(0) var ty: texture_2d<f32>; @group(0) @binding(1) var tu: texture_2d<f32>; @group(0) @binding(2) var tv: texture_2d<f32>; @group(0) @binding(3) var s: sampler;\n"
"struct O { @builtin(position) p: vec4<f32>, @location(0) uv: vec2<f32> }\n"
"@vertex fn vs(@builtin(vertex_index) i: u32) -> O { let q=vec2<f32>(f32((i<<1u)&2u), f32(i&2u)); return O(vec4<f32>(q*vec2<f32>(2.0,-2.0)+vec2<f32>(-1.0,1.0),0.0,1.0), q); }\n"
"@fragment fn fs(o: O) -> @location(0) vec4<f32> { let y=(textureSampleLevel(ty,s,o.uv,0.0).r-0.0627451)*1.1643836; let u=textureSampleLevel(tu,s,o.uv,0.0).r-0.5019608; let v=textureSampleLevel(tv,s,o.uv,0.0).r-0.5019608; return vec4<f32>(y+1.7927411*v, y-0.2132486*u-0.5329093*v, y+2.1124018*u, 1.0); }\n"
"@fragment fn near(o: O) -> @location(0) vec4<f32> { let c=vec2<i32>(o.p.xy); let y=(textureLoad(ty,c,0).r-0.0627451)*1.1643836; let u=textureLoad(tu,c/2,0).r-0.5019608; let v=textureLoad(tv,c/2,0).r-0.5019608; return vec4<f32>(y+1.7927411*v, y-0.2132486*u-0.5329093*v, y+2.1124018*u, 1.0); }\n"
"@fragment fn flat1(o: O) -> @location(0) vec4<f32> { let y=(textureLoad(ty,vec2<i32>(4,4),0).r-0.0627451)*1.1643836; return vec4<f32>(y,y,y,1.0); }\n";
bool bench_video(void *gp, const uint8_t *const p[3], uint32_t w, uint32_t h){
  UiGpu*g=gp;
  if(!V.pso){
    WGPUShaderSourceWGSL ws=WGPU_SHADER_SOURCE_WGSL_INIT; ws.code=sv(VW); WGPUShaderModuleDescriptor md=WGPU_SHADER_MODULE_DESCRIPTOR_INIT; md.nextInChain=&ws.chain;
    WGPUShaderModule m=wgpuDeviceCreateShaderModule(g->device,&md);
    WGPUBindGroupLayoutEntry e[4]; memset(e,0,sizeof e);
    for(uint32_t i=0;i<4;i++){ e[i].binding=i; e[i].visibility=WGPUShaderStage_Fragment; if(i<3){e[i].texture.sampleType=WGPUTextureSampleType_Float; e[i].texture.viewDimension=WGPUTextureViewDimension_2D;} else e[i].sampler.type=WGPUSamplerBindingType_Filtering; }
    WGPUBindGroupLayoutDescriptor ld=WGPU_BIND_GROUP_LAYOUT_DESCRIPTOR_INIT; ld.entryCount=4; ld.entries=e; V.bgl=wgpuDeviceCreateBindGroupLayout(g->device,&ld);
    WGPUPipelineLayoutDescriptor pd=WGPU_PIPELINE_LAYOUT_DESCRIPTOR_INIT; pd.bindGroupLayoutCount=1; pd.bindGroupLayouts=&V.bgl;
    WGPUColorTargetState t=WGPU_COLOR_TARGET_STATE_INIT; t.format=WGPUTextureFormat_BGRA8Unorm; t.writeMask=WGPUColorWriteMask_All;
    WGPUFragmentState f=WGPU_FRAGMENT_STATE_INIT; f.module=m; f.entryPoint=sv(getenv("FS")?getenv("FS"):"fs"); f.targetCount=1; f.targets=&t;
    WGPURenderPipelineDescriptor d=WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT; d.layout=wgpuDeviceCreatePipelineLayout(g->device,&pd); d.vertex.module=m; d.vertex.entryPoint=sv("vs"); d.primitive.topology=WGPUPrimitiveTopology_TriangleList; d.primitive.cullMode=WGPUCullMode_None; d.multisample.count=1; d.multisample.mask=~0u; d.fragment=&f;
    V.pso=wgpuDeviceCreateRenderPipeline(g->device,&d);
  }
  if(V.w!=w||V.h!=h){ V.w=w;V.h=h; for(int k=0;k<3;k++){ WGPUBindGroupEntry b[4]; memset(b,0,sizeof b);
      for(int i=0;i<3;i++){ WGPUTextureDescriptor td=WGPU_TEXTURE_DESCRIPTOR_INIT; td.usage=WGPUTextureUsage_TextureBinding|WGPUTextureUsage_CopyDst; td.format=WGPUTextureFormat_R8Unorm; td.size=(WGPUExtent3D){i?w/2:w,i?h/2:h,1}; V.set[k].t[i]=wgpuDeviceCreateTexture(g->device,&td); b[i].binding=i; b[i].textureView=wgpuTextureCreateView(V.set[k].t[i],NULL);} b[3].binding=3; b[3].sampler=g->linear;
      WGPUBindGroupDescriptor bd=WGPU_BIND_GROUP_DESCRIPTOR_INIT; bd.layout=V.bgl; bd.entryCount=4; bd.entries=b; V.set[k].bg=wgpuDeviceCreateBindGroup(g->device,&bd);} }
  V.at=(V.at+1)%3;
  for(int i=0;i<3;i++){ uint32_t pw=i?w/2:w, ph=i?h/2:h; WGPUTexelCopyTextureInfo dst=WGPU_TEXEL_COPY_TEXTURE_INFO_INIT; dst.texture=V.set[V.at].t[i]; WGPUTexelCopyBufferLayout l=WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT; l.bytesPerRow=pw; l.rowsPerImage=ph; WGPUExtent3D x={pw,ph,1}; wgpuQueueWriteTexture(g->queue,&dst,p[i],(size_t)pw*ph,&l,&x); }
  return V.on=true;
}
static void bench_pass(WGPUCommandEncoder enc, WGPUTexture tex){
  WGPUTextureViewDescriptor vd=WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT; vd.format=WGPUTextureFormat_BGRA8Unorm; vd.dimension=WGPUTextureViewDimension_2D; vd.mipLevelCount=1; vd.arrayLayerCount=1;
  WGPUTextureView v=wgpuTextureCreateView(tex,&vd);
  WGPURenderPassColorAttachment ca=WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT; ca.view=v; ca.loadOp=WGPULoadOp_Clear; ca.storeOp=WGPUStoreOp_Store; ca.clearValue=(WGPUColor){0,0,0,1};
  WGPURenderPassDescriptor r=WGPU_RENDER_PASS_DESCRIPTOR_INIT; r.colorAttachmentCount=1; r.colorAttachments=&ca; WGPURenderPassEncoder p=wgpuCommandEncoderBeginRenderPass(enc,&r);
  wgpuRenderPassEncoderSetPipeline(p,V.pso); wgpuRenderPassEncoderSetBindGroup(p,0,V.set[V.at].bg,0,NULL); wgpuRenderPassEncoderDraw(p,3,1,0,0); wgpuRenderPassEncoderEnd(p); wgpuRenderPassEncoderRelease(p); wgpuTextureViewRelease(v);
}

static const uint8_t *CP; void bench_copy_set(const uint8_t*p){CP=p;}
static void bench_copy(UiGpu*g, WGPUTexture t){ WGPUTexelCopyTextureInfo d=WGPU_TEXEL_COPY_TEXTURE_INFO_INIT; d.texture=t; WGPUTexelCopyBufferLayout l=WGPU_TEXEL_COPY_BUFFER_LAYOUT_INIT; l.bytesPerRow=g->px_w*4; l.rowsPerImage=g->px_h; WGPUExtent3D x={g->px_w,g->px_h,1}; wgpuQueueWriteTexture(g->queue,&d,CP,(size_t)g->px_w*4*g->px_h,&l,&x); }
