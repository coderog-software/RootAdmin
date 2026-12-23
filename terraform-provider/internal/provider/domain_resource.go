package provider

import (
	"context"
	"errors"
	"net/url"

	"github.com/hashicorp/terraform-plugin-framework/path"
	"github.com/hashicorp/terraform-plugin-framework/resource"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/planmodifier"
	"github.com/hashicorp/terraform-plugin-framework/resource/schema/stringplanmodifier"
	"github.com/hashicorp/terraform-plugin-framework/types"

	"github.com/coderog-software/rootadmin/terraform-provider/internal/client"
)

type domainResource struct{ c *client.Client }

func newDomainResource() resource.Resource { return &domainResource{} }

type domainModel struct {
	ID       types.String `tfsdk:"id"`
	Hostname types.String `tfsdk:"hostname"`
	ServerID types.String `tfsdk:"server_id"`
	Upstream types.String `tfsdk:"upstream"`
	Status   types.String `tfsdk:"status"`
}

func (r *domainResource) Metadata(_ context.Context, req resource.MetadataRequest, resp *resource.MetadataResponse) {
	resp.TypeName = req.ProviderTypeName + "_domain"
}

func (r *domainResource) Schema(_ context.Context, _ resource.SchemaRequest, resp *resource.SchemaResponse) {
	replace := []planmodifier.String{stringplanmodifier.RequiresReplace()}
	resp.Schema = schema.Schema{
		Description: "Routes a domain to an app on a server (host:port on the server or a private network), with automatic HTTPS. " +
			"For a project's own domain, set production_domain on rootadmin_project instead.",
		Attributes: map[string]schema.Attribute{
			"id":        schema.StringAttribute{Computed: true, PlanModifiers: []planmodifier.String{stringplanmodifier.UseStateForUnknown()}},
			"hostname":  schema.StringAttribute{Required: true, PlanModifiers: replace},
			"server_id": schema.StringAttribute{Required: true, PlanModifiers: replace},
			"upstream":  schema.StringAttribute{Required: true, Description: "host:port, e.g. 127.0.0.1:8080."},
			"status":    schema.StringAttribute{Computed: true},
		},
	}
}

func (r *domainResource) Configure(_ context.Context, req resource.ConfigureRequest, resp *resource.ConfigureResponse) {
	r.c = clientFrom(req.ProviderData, &resp.Diagnostics)
}

// ImportState takes the hostname.
func (r *domainResource) ImportState(ctx context.Context, req resource.ImportStateRequest, resp *resource.ImportStateResponse) {
	resource.ImportStatePassthroughID(ctx, path.Root("hostname"), req, resp)
}

func (r *domainResource) fill(ctx context.Context, m *domainModel) (bool, error) {
	var d client.Domain
	if err := r.c.Get(ctx, "/domains/"+url.PathEscape(m.Hostname.ValueString()), &d); err != nil {
		if errors.Is(err, client.ErrNotFound) {
			return false, nil
		}
		return true, err
	}
	m.ID = types.StringValue(d.ID)
	m.Hostname = keepIfSame(m.Hostname, &d.Hostname)
	m.ServerID = types.StringValue(d.ServerID)
	m.Upstream = keepIfSame(m.Upstream, &d.Upstream)
	m.Status = types.StringValue(d.Status)
	return true, nil
}

func (r *domainResource) attach(ctx context.Context, m *domainModel) error {
	return r.c.Run(ctx, "domain.attach", map[string]any{
		"serverId": m.ServerID.ValueString(),
		"hostname": m.Hostname.ValueString(),
		"upstream": m.Upstream.ValueString(),
	}, nil)
}

func (r *domainResource) Create(ctx context.Context, req resource.CreateRequest, resp *resource.CreateResponse) {
	var plan domainModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.attach(ctx, &plan); err != nil {
		resp.Diagnostics.AddError("Could not attach domain", err.Error())
		return
	}
	if _, err := r.fill(ctx, &plan); err != nil {
		resp.Diagnostics.AddError("Could not read domain", err.Error())
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *domainResource) Read(ctx context.Context, req resource.ReadRequest, resp *resource.ReadResponse) {
	var state domainModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	found, err := r.fill(ctx, &state)
	if err != nil {
		resp.Diagnostics.AddError("Could not read domain", err.Error())
		return
	}
	if !found {
		resp.State.RemoveResource(ctx)
		return
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, state)...)
}

// Update re-attaches, which changes the upstream.
func (r *domainResource) Update(ctx context.Context, req resource.UpdateRequest, resp *resource.UpdateResponse) {
	var plan domainModel
	resp.Diagnostics.Append(req.Plan.Get(ctx, &plan)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.attach(ctx, &plan); err != nil {
		resp.Diagnostics.AddError("Could not update domain", err.Error())
		return
	}
	if _, err := r.fill(ctx, &plan); err != nil {
		resp.Diagnostics.AddError("Could not read domain", err.Error())
	}
	resp.Diagnostics.Append(resp.State.Set(ctx, plan)...)
}

func (r *domainResource) Delete(ctx context.Context, req resource.DeleteRequest, resp *resource.DeleteResponse) {
	var state domainModel
	resp.Diagnostics.Append(req.State.Get(ctx, &state)...)
	if resp.Diagnostics.HasError() {
		return
	}
	if err := r.c.Run(ctx, "domain.detach", map[string]any{"hostname": state.Hostname.ValueString()}, nil); err != nil {
		resp.Diagnostics.AddError("Could not detach domain", err.Error())
	}
}
